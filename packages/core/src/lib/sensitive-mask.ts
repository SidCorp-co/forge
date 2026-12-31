// REQ-146 BC-1: the one mask of a project's sensitive values, handed in by project-config at boot.

type SensitiveMask = <T>(projectId: string, value: T) => Promise<T>;

let provided: SensitiveMask | null = null;

export function provideSensitiveMask(mask: SensitiveMask): void {
  provided = mask;
}

export function maskSensitive<T>(projectId: string, value: T): Promise<T> {
  if (!provided) {
    throw new Error(
      'sensitive mask: none was provided, so a sensitive value could not be taken out; the process entry calls provideSensitiveMask before it serves',
    );
  }
  return provided(projectId, value);
}
