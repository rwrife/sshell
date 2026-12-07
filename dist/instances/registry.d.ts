export interface InstanceRecord {
    version: 1;
    name: string;
    pid: number;
    state: "starting" | "running" | "stopped" | "failed";
    createdAt: string;
    stoppedAt?: string;
    distro: string;
    workdir?: string;
    url?: string;
    token?: string;
    error?: string;
    consoleExitCode?: number;
}
export declare function instanceRoot(): string;
export declare function validateInstanceName(name: string): string;
export declare function instanceDir(name: string): string;
export declare function pidAlive(pid: number): boolean;
export declare function writeInstance(record: InstanceRecord): Promise<void>;
export declare function reserveInstance(options: {
    name?: string;
    distro: string;
    workdir?: string;
}): Promise<InstanceRecord>;
export declare function readInstance(name: string): Promise<InstanceRecord>;
export declare function listInstances(): Promise<InstanceRecord[]>;
export declare function publicInstance(record: InstanceRecord): Omit<InstanceRecord, "token" | "url">;
