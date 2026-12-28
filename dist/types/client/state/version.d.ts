declare global {
    interface Window {
        __PMX_BOOT_SERVER_VERSION?: string;
        __PMX_BOOT_BUNDLE_STAMP?: string;
    }
}
export declare const reloadAvailable: import("@preact/signals-core").Signal<boolean>;
export declare function observeBuild(version: unknown, stamp: unknown): boolean;
export declare function packageStatus(current: unknown, latest: unknown): {
    message: string;
    update?: undefined;
} | {
    message: string;
    update: string;
};
