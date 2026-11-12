export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  /** Linked employee code (E-101) and name — used for self-service scoping. */
  employeeId?: string;
  employeeName?: string;
  /** Sites this user is limited to (empty = all). */
  sites: string[];
  /** Sites-register rows this user may see (narrower than `sites`: other blocks of a named block's project are excluded). */
  blocks?: string[];
  tv: number;
  status: string;
}
