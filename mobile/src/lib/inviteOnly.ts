/** Invite-only launch switch. The server (app_settings.invite_only, returned by /status) wins when it says anything; otherwise the build default. */
export function resolveInviteOnly(server: boolean | null | undefined, buildDefault: boolean): boolean {
  return typeof server === 'boolean' ? server : buildDefault;
}
