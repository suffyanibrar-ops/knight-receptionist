"use client";

import * as React from "react";
import { useActionState } from "react";
import { Button, Input, FormField, Select, Badge, useToast, ConfirmDialog } from "@/ui";
import { Dropdown, DropdownItem } from "@/ui/dropdown";
import { Modal } from "@/ui/overlay";
import {
  inviteMemberAction,
  revokeInviteAction,
  changeMemberRoleAction,
  setMemberStatusAction,
  revokeMemberSessionsAction,
  removeMemberAction,
  updateMemberPermissionsAction,
  type StaffState,
} from "@/app/(app)/settings/staff/actions";
import {
  assignStaffLocationAction,
  unassignStaffLocationAction,
} from "@/app/(app)/settings/locations/actions";
import { roleLabel } from "@/auth/rbac";
import type { Role } from "@/db/types";
import { IconCheck, IconChevron } from "@/ui/icons";

const initialState: StaffState = {};

export function InviteForm() {
  const [state, action, pending] = useActionState(inviteMemberAction, initialState);
  const { toast } = useToast();
  const [copiedLink, setCopiedLink] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (state.error) toast(state.error, "error");
  }, [state, toast]);

  const copy = async () => {
    if (!state.inviteLink) return;
    try {
      await navigator.clipboard.writeText(state.inviteLink);
      setCopiedLink(state.inviteLink);
      toast("Link copied.", "success");
    } catch {
      toast("Could not copy — select and copy manually.", "error");
    }
  };

  return (
    <form action={action} className="rounded-xl border border-line bg-surface">
      <div className="border-b border-line px-5 py-4">
        <h2 className="text-[15px] font-semibold">Invite a team member</h2>
        <p className="mt-0.5 text-[13px] text-ink-2">
          They&apos;ll choose their own password from the invitation link — you never see it.
        </p>
      </div>
      <div className="space-y-4 px-5 py-4">
        {state.error && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">
            {state.error}
          </div>
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_180px]">
          <FormField label="Email" htmlFor="invite-email" required>
            <Input id="invite-email" name="email" type="email" placeholder="colleague@clinic.com" required />
          </FormField>
          <FormField label="Role" htmlFor="invite-role" required>
            <Select id="invite-role" name="role" defaultValue="receptionist">
              <option value="admin">Administrator</option>
              <option value="receptionist">Receptionist</option>
              <option value="provider">Provider</option>
              <option value="viewer">Read-only</option>
            </Select>
          </FormField>
        </div>

        {state.inviteLink && (
          <div className="rounded-lg border border-accent/30 bg-accent-soft p-3.5">
            <p className="text-[13px] font-medium text-accent">{state.success ?? "Invitation ready."}</p>
            <p className="mt-1 text-[12.5px] text-ink-2">
              Email delivery isn&apos;t configured yet — copy this link and send it yourself. It expires in 7 days.
            </p>
            <div className="mt-2 flex gap-2">
              <Input
                readOnly
                value={state.inviteLink}
                onFocus={(e) => e.currentTarget.select()}
                className="h-8 bg-surface text-[12.5px]"
                aria-label="Invitation link"
              />
              <Button type="button" variant="secondary" size="sm" onClick={copy}>
                {copiedLink === state.inviteLink ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        )}
      </div>
      <div className="flex justify-end border-t border-line px-5 py-3.5">
        <Button type="submit" loading={pending}>
          Create invitation
        </Button>
      </div>
    </form>
  );
}

export interface MemberPermissionsInfo {
  grant: string[];
  deny: string[];
  effective: string[];
}

export function MemberRow({
  membershipId,
  name,
  email,
  role,
  isSelf,
  isLastOwner,
  canManage,
  accountStatus,
  lastLoginLabel,
  actorPermissions,
  permissions,
  userId,
  locationAssignments,
  locations,
  scoping,
}: {
  membershipId: string;
  name: string;
  email: string;
  role: Role;
  isSelf: boolean;
  isLastOwner: boolean;
  canManage: boolean;
  /** "active" | "suspended" — from the user row, resolved server-side. */
  accountStatus: string;
  /** Precomputed server-side (never Date.now() in client render). */
  lastLoginLabel: string;
  /** Permissions the acting manager holds — caps what can be granted/denied. */
  actorPermissions: string[];
  permissions: MemberPermissionsInfo;
  userId: string;
  locationAssignments: { id: string; location_name: string; role: string }[];
  locations: { id: string; name: string }[];
  scoping: string;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<"suspend" | "restore" | "revoke" | "remove" | null>(null);
  const [permOpen, setPermOpen] = React.useState(false);
  const [locOpen, setLocOpen] = React.useState(false);
  const suspended = accountStatus === "suspended";

  const removeAssignment = async (assignmentId: string) => {
    setBusy(true);
    const res = await unassignStaffLocationAction(assignmentId);
    setBusy(false);
    if (res.ok) toast("Location assignment removed.", "success");
    else toast(res.error ?? "Could not remove assignment.", "error");
  };

  const changeRole = async (next: Role) => {
    setBusy(true);
    const res = await changeMemberRoleAction(membershipId, next);
    setBusy(false);
    if (res.ok) toast("Role updated.", "success");
    else toast(res.error ?? "Could not update role.", "error");
  };

  const runAction = async (
    fn: () => Promise<{ ok: boolean; error?: string }>,
    okMsg: string,
  ) => {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    setConfirm(null);
    if (res.ok) toast(okMsg, "success");
    else toast(res.error ?? "Something went wrong.", "error");
  };

  const initials = name
    .split(" ")
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const manageDisabled = busy || (isLastOwner && role === "owner" && !isSelf);

  return (
    <tr className={`border-b border-line last:border-0 ${suspended ? "bg-surface-2/40" : ""}`}>
      <td className="px-5 py-3">
        <div className="flex items-center gap-3">
          <span className={`flex size-8 shrink-0 items-center justify-center rounded-full text-[11.5px] font-semibold ${suspended ? "bg-surface-2 text-ink-3" : "bg-accent-soft text-accent"}`}>
            {initials || "?"}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[13.5px] font-medium text-ink">
              {name || "—"}
              {isSelf && <span className="ml-1.5 text-[11.5px] font-normal text-ink-3">(you)</span>}
              {suspended && <Badge tone="red" className="ml-2">Suspended</Badge>}
            </p>
            <p className="truncate text-[12.5px] text-ink-2">{email}</p>
          </div>
        </div>
      </td>
      <td className="px-5 py-3">
        <Badge tone={role === "owner" ? "green" : "neutral"}>{roleLabel(role)}</Badge>
        <p className="mt-1 text-[11.5px] text-ink-3">
          {permissions.effective.length} permissions
          {permissions.grant.length > 0 || permissions.deny.length > 0 ? " · customized" : ""}
        </p>
      </td>
      <td className="px-5 py-3">
        <button
          type="button"
          onClick={() => setLocOpen(true)}
          className="text-left"
          title="Location assignments"
        >
          {locationAssignments.length === 0 ? (
            <Badge tone="neutral">{scoping === "enforced" ? "No locations" : "All locations"}</Badge>
          ) : (
            <span className="flex max-w-[180px] flex-wrap gap-1">
              {locationAssignments.map((a) => (
                <Badge key={a.id} tone="blue">{a.location_name}</Badge>
              ))}
            </span>
          )}
          <span className="mt-1 block text-[11.5px] text-[var(--accent)]">Edit →</span>
        </button>
      </td>
      <td className="px-5 py-3 text-[12.5px] text-ink-2">{lastLoginLabel}</td>
      <td className="px-5 py-3 text-right">
        {canManage && (
          <div className="flex items-center justify-end gap-1.5">
            {role !== "owner" && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setPermOpen(true)}
                title="Customize permissions"
              >
                Permissions
              </Button>
            )}
            {!isSelf && (
              <Dropdown
                width="w-52"
                trigger={({ toggle, open }) => (
                  <button
                    type="button"
                    onClick={toggle}
                    disabled={manageDisabled}
                    aria-expanded={open}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[12.5px] font-medium text-ink hover:bg-surface-2 disabled:opacity-50"
                  >
                    Manage <IconChevron className="size-3.5 text-ink-3" />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    {(["owner", "admin", "receptionist", "provider", "viewer"] as Role[]).map((r) => (
                      <DropdownItem
                        key={r}
                        onClick={() => {
                          close();
                          if (r !== role) void changeRole(r);
                        }}
                      >
                        <span className="flex-1">Role: {roleLabel(r)}</span>
                        {r === role && <IconCheck className="size-4 text-accent" />}
                      </DropdownItem>
                    ))}
                    <DropdownItem
                      onClick={() => {
                        close();
                        setConfirm("revoke");
                      }}
                    >
                      Sign out everywhere
                    </DropdownItem>
                    {suspended ? (
                      <DropdownItem
                        onClick={() => {
                          close();
                          void runAction(() => setMemberStatusAction(membershipId, "active"), "Account restored.");
                        }}
                      >
                        Restore account
                      </DropdownItem>
                    ) : (
                      <DropdownItem
                        onClick={() => {
                          close();
                          setConfirm("suspend");
                        }}
                      >
                        Suspend account
                      </DropdownItem>
                    )}
                    {role !== "owner" && (
                      <DropdownItem
                        onClick={() => {
                          close();
                          setConfirm("remove");
                        }}
                      >
                        Remove from clinic
                      </DropdownItem>
                    )}
                  </>
                )}
              </Dropdown>
            )}
            {isSelf && <span className="text-[12.5px] text-ink-3">—</span>}
          </div>
        )}
        {!canManage && <span className="text-[12.5px] text-ink-3">—</span>}
      </td>

      <ConfirmDialog
        open={confirm === "suspend"}
        title={`Suspend ${name || email}?`}
        message="They are signed out everywhere and lose all access immediately. Their data and history are kept, and you can restore the account any time."
        confirmLabel="Suspend account"
        destructive
        loading={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runAction(() => setMemberStatusAction(membershipId, "suspended"), "Account suspended — access revoked.")}
      />
      <ConfirmDialog
        open={confirm === "revoke"}
        title={`Sign out ${name || email} everywhere?`}
        message={`All their active sessions are revoked. Their account stays ${suspended ? "suspended" : "active"}.`}
        confirmLabel="Revoke sessions"
        destructive
        loading={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runAction(() => revokeMemberSessionsAction(membershipId), "Sessions revoked.")}
      />
      <ConfirmDialog
        open={confirm === "remove"}
        title={`Remove ${name || email} from the clinic?`}
        message="Their membership is deleted and sessions revoked. The user account itself is preserved. This cannot be undone from this screen."
        confirmLabel="Remove member"
        destructive
        loading={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runAction(() => removeMemberAction(membershipId), "Member removed.")}
      />
      {permOpen && (
        <PermissionsModal
          membershipId={membershipId}
          memberName={name || email}
          role={role}
          initial={permissions}
          actorPermissions={actorPermissions}
          onClose={() => setPermOpen(false)}
        />
      )}
      {locOpen && (
        <LocationAssignmentsModal
          userId={userId}
          memberName={name || email}
          assignments={locationAssignments}
          locations={locations}
          canManage={canManage}
          scoping={scoping}
          onRemove={(id) => void removeAssignment(id)}
          onClose={() => setLocOpen(false)}
        />
      )}
    </tr>
  );
}

/** Assign this member to locations with a per-location role. */
export function LocationAssignmentsModal({
  userId,
  memberName,
  assignments,
  locations,
  canManage,
  scoping,
  onRemove,
  onClose,
}: {
  userId: string;
  memberName: string;
  assignments: { id: string; location_name: string; role: string }[];
  locations: { id: string; name: string }[];
  canManage: boolean;
  scoping: string;
  onRemove: (assignmentId: string) => void;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [state, formAction, pending] = useActionState(assignStaffLocationAction, initialState);

  React.useEffect(() => {
    if (state.success) toast(state.success, "success");
    else if (state.error) toast(state.error, "error");
  }, [state, toast]);

  const ROLE_LABELS: Record<string, string> = {
    location_manager: "Location manager",
    location_receptionist: "Receptionist",
    location_provider: "Provider",
    location_viewer: "Read-only",
  };

  return (
    <Modal open onClose={onClose} title={`Location access — ${memberName}`}>
      <div className="space-y-4">
        <p className="text-[13px] text-ink-2">
          {scoping === "enforced"
            ? "Enforced scoping: this member sees only the locations listed below (org admins always see all)."
            : "Open access: this member currently sees every location. Adding an assignment switches the clinic to enforced scoping."}
        </p>
        {assignments.length > 0 ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {assignments.map((a) => (
              <li key={a.id} className="flex items-center justify-between px-3 py-2">
                <div>
                  <p className="text-sm font-medium">{a.location_name}</p>
                  <p className="text-[12.5px] text-ink-2">{ROLE_LABELS[a.role] ?? a.role}</p>
                </div>
                {canManage && (
                  <Button variant="secondary" size="sm" onClick={() => onRemove(a.id)}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-line-strong px-3 py-4 text-center text-[13px] text-ink-2">
            No location assignments yet.
          </p>
        )}
        {canManage && locations.length > 0 && (
          <form action={formAction} className="flex items-end gap-2 border-t border-line pt-4">
            <input type="hidden" name="user_id" value={userId} />
            <FormField label="Location" htmlFor="assign-loc">
              <Select id="assign-loc" name="location_id" required>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </Select>
            </FormField>
            <FormField label="Role" htmlFor="assign-loc-role">
              <Select id="assign-loc-role" name="role" defaultValue="location_receptionist">
                {Object.entries(ROLE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </Select>
            </FormField>
            <Button type="submit" loading={pending}>Assign</Button>
          </form>
        )}
      </div>
    </Modal>
  );
}

export function PermissionsModal({
  membershipId,
  memberName,
  role,
  initial,
  actorPermissions,
  onClose,
}: {
  membershipId: string;
  memberName: string;
  role: Role;
  initial: MemberPermissionsInfo;
  actorPermissions: string[];
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);

  // Effective permission = role base − denies + grants. The toggle computes the
  // resulting grant/deny lists against the role base — identical to what the
  // backend enforces.
  const base = new Set(initial.effective);
  for (const g of initial.grant) base.add(g);
  for (const d of initial.deny) base.delete(d);
  const roleBase = base;

  const [state, setState] = React.useState<Set<string>>(() => {
    const s = new Set(roleBase);
    return s;
  });

  const toggle = (p: string) => {
    setState((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const save = async () => {
    setBusy(true);
    // Derive overrides: anything in state that's not in the role base is a
    // grant; anything in the role base missing from state is a deny.
    const grant = [...state].filter((p) => !roleBase.has(p));
    const deny = [...roleBase].filter((p) => !state.has(p));
    const res = await updateMemberPermissionsAction(membershipId, { grant, deny });
    setBusy(false);
    if (res.ok) {
      toast("Permissions saved.", "success");
      onClose();
    } else {
      toast(res.error ?? "Could not save permissions.", "error");
    }
  };

  const groups = PERMISSION_GROUPS_CLIENT;

  return (
    <ConfirmDialog
      open
      title={`Permissions — ${memberName}`}
      message={`Base role: ${roleLabel(role)}. Check what this person can do; only permissions you hold yourself can be changed.`}
      confirmLabel={busy ? "Saving…" : "Save permissions"}
      onCancel={onClose}
      onConfirm={() => void save()}
      loading={busy}
    >
      <div className="max-h-80 space-y-4 overflow-y-auto pr-1 text-left">
        {groups.map((group) => (
          <div key={group.area}>
            <p className="text-[12px] font-semibold uppercase tracking-wide text-ink-3">{group.area}</p>
            <p className="mt-0.5 text-[11.5px] text-ink-3">{group.description}</p>
            <div className="mt-1.5 space-y-1">
              {group.permissions.map((p) => {
                const editable = actorPermissions.includes(p);
                const checked = state.has(p);
                return (
                  <label
                    key={p}
                    className={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] ${
                      editable ? "cursor-pointer hover:bg-surface-2/60" : "opacity-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="size-3.5"
                      checked={checked}
                      disabled={!editable}
                      onChange={() => toggle(p)}
                    />
                    <span className="flex-1">
                      <span className="font-medium text-ink">{permissionLabel(p)}</span>
                      <span className="ml-1.5 text-[11px] text-ink-3">{p}</span>
                    </span>
                    {!editable && <span className="text-[10.5px] text-ink-3">you don&apos;t hold this</span>}
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </ConfirmDialog>
  );
}

export function InviteRow({
  id,
  email,
  role,
  expiresLabel,
}: {
  id: string;
  email: string;
  role: Role;
  /** Precomputed at request time on the server (never Date.now() during prerender). */
  expiresLabel: string;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);

  const revoke = async () => {
    if (!window.confirm(`Revoke the invitation for ${email}?`)) return;
    setBusy(true);
    const res = await revokeInviteAction(id);
    setBusy(false);
    if (res.ok) toast("Invitation revoked.", "success");
    else toast(res.error ?? "Could not revoke the invitation.", "error");
  };

  return (
    <tr className="border-b border-line last:border-0">
      <td className="px-5 py-3 text-[13.5px] text-ink">{email}</td>
      <td className="px-5 py-3">
        <Badge>{roleLabel(role)}</Badge>
      </td>
      <td className="px-5 py-3 text-[12.5px] text-ink-2">{expiresLabel}</td>
      <td className="px-5 py-3 text-right">
        <Button variant="ghost" size="sm" onClick={revoke} loading={busy}>
          Revoke
        </Button>
      </td>
    </tr>
  );
}

// Client copy of the task-area grouping (kept in sync with auth/rbac).
const PERMISSION_GROUPS_CLIENT: { area: string; description: string; permissions: string[] }[] = [
  { area: "Dashboard", description: "The daily overview of calls, appointments and follow-ups.", permissions: ["clinic:read", "analytics:read"] },
  { area: "Calendar & appointments", description: "Booking, rescheduling, cancelling and check-ins.", permissions: ["appointments:read", "appointments:write", "schedules:read", "schedules:manage", "appointment_types:read", "appointment_types:manage", "locations:read", "locations:manage"] },
  { area: "Patients", description: "Patient records, contact details and notes.", permissions: ["patients:read", "patients:write", "providers:read", "providers:manage"] },
  { area: "Calls", description: "The call log and what happened on each call.", permissions: ["calls:read", "calls:manage"] },
  { area: "Call transcripts", description: "Word-for-word transcripts of what was said on calls. More sensitive than call metadata — grant deliberately.", permissions: ["calls:transcripts:read"] },
  { area: "Follow-ups", description: "The team's callback and task queue.", permissions: ["tasks:read", "tasks:write"] },
  { area: "Messages", description: "Emails and texts the platform sends to patients.", permissions: ["messages:read", "messages:manage"] },
  { area: "Knowledge base", description: "Approved information the AI receptionist may use.", permissions: ["knowledge:read", "knowledge:manage"] },
  { area: "AI receptionist", description: "Configuration and test calls for the voice agent.", permissions: ["ai:read", "ai:manage"] },
  { area: "Staff management", description: "Inviting teammates, roles and account status.", permissions: ["staff:read", "staff:manage"] },
  { area: "Clinic settings", description: "Clinic profile, hours and integrations.", permissions: ["clinic:manage", "integrations:read", "integrations:manage"] },
  { area: "Security & audit history", description: "Who did what, and account safety controls.", permissions: ["security:read", "security:manage"] },
];

function permissionLabel(p: string): string {
  const labels: Record<string, string> = {
    "clinic:read": "View clinic profile",
    "clinic:manage": "Edit clinic settings",
    "staff:read": "View staff list",
    "staff:manage": "Manage staff accounts",
    "locations:read": "View locations",
    "locations:manage": "Manage locations",
    "providers:read": "View providers",
    "providers:manage": "Manage providers",
    "schedules:read": "View provider schedules",
    "schedules:manage": "Edit schedules & time off",
    "appointment_types:read": "View appointment types",
    "appointment_types:manage": "Manage appointment types",
    "appointments:read": "View appointments",
    "appointments:write": "Book & change appointments",
    "patients:read": "View patient records",
    "patients:write": "Create & edit patients",
    "calls:read": "View call log",
    "calls:manage": "Manage calls",
    "calls:transcripts:read": "Read call transcripts",
    "tasks:read": "View follow-ups",
    "tasks:write": "Work & create follow-ups",
    "knowledge:read": "View knowledge base",
    "knowledge:manage": "Edit knowledge base",
    "ai:read": "View AI settings",
    "ai:manage": "Configure AI receptionist",
    "messages:read": "View message log",
    "messages:manage": "Resend & manage messages",
    "analytics:read": "View analytics",
    "integrations:read": "View integrations",
    "integrations:manage": "Manage integrations",
    "security:read": "View audit history",
    "security:manage": "Manage security settings",
  };
  return labels[p] ?? p;
}
