/** The chat message ids a text cites: Rocket.Chat's are 17 letters and digits. */
export const citedChatIds = (text: string): string[] => [
  ...new Set(text.match(/(?<![A-Za-z0-9])[A-Za-z0-9]{17}(?![A-Za-z0-9])/g) ?? []),
];
