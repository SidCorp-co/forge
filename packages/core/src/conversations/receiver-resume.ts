// A channel's receiver record is woken for the next turn whatever it ended as; its CLI conversation is resumed only
// where the box that holds it is the one picked and it ever reported one (ISS-2111 criterion 15).
export function receiverResumes(
  earlier: { claudeSessionId: string | null; deviceId: string | null } | null,
  deviceId: string,
): boolean {
  return earlier !== null && earlier.claudeSessionId !== null && earlier.deviceId === deviceId;
}
