export type DoctorStatus = "pass" | "warn" | "fail";
export interface DoctorCheck {
    id: string;
    status: DoctorStatus;
    message: string;
}
export interface DoctorReport {
    version: 1;
    ok: boolean;
    checks: DoctorCheck[];
}
export interface DoctorOptions {
    platform?: NodeJS.Platform;
    nodeVersion?: string;
    baseImageCacheDir?: string;
    cacheDir?: string;
    lookupHost?: (hostname: string) => Promise<unknown>;
}
export declare function runDoctor(options?: DoctorOptions): Promise<DoctorReport>;
export declare function formatDoctorReport(report: DoctorReport): string;
