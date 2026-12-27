import type { VariableView } from '@forge/contracts/variables';
import { actingDeclarations } from './acting-secret-door.js';
import { actingSecretDoor, secretValueDoors } from './secret-value-door.js';
import { listTestingProfiles } from './service.js';

/** Where each named secret's value is read by an agent: its testing profiles' doors and the acting one. */
export async function withValueDoors(
  projectId: string,
  views: VariableView[],
): Promise<VariableView[]> {
  if (!views.some((v) => v.ref !== null)) return views;
  const [profiles, acting] = await Promise.all([
    listTestingProfiles(projectId),
    actingDeclarations(projectId),
  ]);
  return views.map((v) => {
    if (v.ref === null) return v;
    const ref = `secret://${v.ref}`;
    const acts = acting.some((a) => a.secret === ref);
    return {
      ...v,
      valueAt: [
        ...secretValueDoors(profiles, ref),
        ...(acts ? [actingSecretDoor(projectId, ref)] : []),
      ],
    };
  });
}
