export declare function backupContent(directory: string, folder: string): Promise<{
    bundle: string;
    sha256: string;
}>;
export declare function restoreContent(bundle: string, directory: string): Promise<{
    directory: string;
    sha256: string;
}>;
