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
  tv: number;
  status: string;
}
