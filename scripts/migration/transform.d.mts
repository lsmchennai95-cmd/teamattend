export declare function deterministicUuid(namespace: string, key: string): string;

export interface TransformedSnapshot {
  report: {
    counts: Record<string, number>;
    overlappingLeaveRecords: Array<{ legacyRecordId: string; employeeUid: string; conflictDate: string }>;
    warnings: string[];
  };
  authInviteManifest: Array<{
    legacyFirebaseUid: string;
    email: string;
    displayName: string;
    disabled: boolean;
    onboardingAction: string;
  }>;
  officeSettings: Record<string, unknown> | null;
  tables: {
    profiles: Array<Record<string, unknown>>;
    userRoles: Array<Record<string, unknown>>;
    employees: Array<Record<string, unknown>>;
    employeePolicyAssignments: Array<Record<string, unknown>>;
    leavePolicies: Array<Record<string, unknown>>;
    leavePolicyVersions: Array<Record<string, unknown>>;
    holidays: Array<Record<string, unknown>>;
    attendance: Array<Record<string, unknown>>;
    leaveRequests: Array<Record<string, unknown>>;
    leaveRequestDays: Array<Record<string, unknown>>;
    employeeLeaveBalances: Array<{ employee_id: string; available_days: number; used_days: number }>;
    leaveTransactions: Array<Record<string, unknown>>;
    monthlySummaries: Array<Record<string, unknown>>;
    registrationRequests: Array<Record<string, unknown>>;
    auditLogs: Array<Record<string, unknown>>;
  };
}

export declare function transformFirebaseSnapshot(snapshot: Record<string, unknown>): TransformedSnapshot;
