import { compareVersions } from '@/lib/format';

/** The part of GET /status that decides whether the installed build must / may update. */
export interface UpdateStatusInput {
  min_app_version?: string | null;
  latest_version?: string | null;
  update_required?: boolean;
  update_available?: boolean;
  latest_version_critical?: boolean;
}
export interface UpdateDecision {
  /** Blocks the app until updated: below the POS "minimum version", or a newer version the POS marked critical/mandatory. */
  required: boolean;
  /** A newer version is published (soft prompt, can be dismissed). */
  available: boolean;
}

/**
 * Pure: one rule for the blocking screen and the "update available" sheet, driven by the POS "App Versions" settings
 * (minimum version, latest version, "critical update"). The server's own verdict wins when it sent one (it knows the installed version we told it).
 */
export function decideUpdate(status: UpdateStatusInput | null | undefined, installed: string): UpdateDecision {
  if (!status) return { required: false, available: false };
  const below = (v?: string | null) => (v ? compareVersions(installed, v) < 0 : false);
  const belowMin = status.update_required ?? below(status.min_app_version);
  const available = status.update_available ?? below(status.latest_version);
  const critical = status.latest_version_critical === true && available;
  return { required: Boolean(belowMin || critical), available };
}
