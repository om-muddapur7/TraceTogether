export type Participant = { id: string; name: string; online: boolean };
export type InviteRoster = {
  participants: { name: string; online: boolean; controller: boolean }[];
  full: boolean;
};
export type Message = {
  id: string; role: 'user' | 'assistant'; author: string | null; text: string;
  agent?: Agent;
  edits?: ProposedEdit[];
};
export type Provider = 'demo' | 'openai' | 'gemini' | 'claude' | 'chatgpt';
export type LiveProvider = Exclude<Provider, 'demo' | 'chatgpt'>;
// An empty selection uses every saved file in the workspace.
export type Agent = {
  mode: 'debug' | 'build'; provider: Provider; files: string[]; activeFile?: string;
  modelId?: string; planParticipantId?: string;
};
export type Model = { id: Provider; name: string; model: string; available: boolean };
export type ChatGPTModel = { id: string; name: string };
export type ChatGPTStatus = { models: ChatGPTModel[]; error?: string };
export type ProjectFile = { path: string; text: string; version: number };
export type ProposedEdit = { path: string; text: string; version: number | null };
export type RoomState = {
  controllerId: string;
  participants: Participant[];
  messages: Message[];
  partial: Message | null;
  failure: string | null;
  project: { name: string; files: ProjectFile[] };
  usage: RoomUsage;
};
export type Plan = 'pro' | 'studio';
export type Tier = 'free' | Plan;
export const planLimits: Record<Tier, number> = { free: 30, pro: 150, studio: 500 };
export type RoomUsage = { tier: Tier; used: number; limit: number; ceiling: number; customized: boolean };
export type Config = {
  clerkKey: string | null;
  demoModel: boolean;
  defaultProvider: Provider;
  models: Model[];
  chatgptPlan: boolean;
  checkout: Record<Plan, boolean>;
  clerkBilling?: boolean;
};
export type Access = { room: string; participantId: string; credential: string };
export type Action =
  | { type: 'prompt'; text: string; agent?: Agent }
  | { type: 'handoff' }
  | { type: 'retry'; agent?: Agent }
  | { type: 'chatgpt-connect' | 'chatgpt-disconnect' }
  | { type: 'project'; name: string }
  | { type: 'import'; files: { path: string; text: string }[] }
  | { type: 'save'; path: string; text: string; version: number }
  | { type: 'apply'; messageId: string; index: number }
  | { type: 'history'; path: string }
  | { type: 'restore'; path: string; version: number; currentVersion: number }
  | { type: 'set-limit'; limit: number | null };
export type ServerEvent =
  | { type: 'state'; state: RoomState }
  | { type: 'delta'; id: string; text: string }
  | { type: 'history'; path: string; versions: ProjectFile[] }
  | { type: 'chatgpt-status'; status: ChatGPTStatus }
  | { type: 'chatgpt-link'; url: string }
  | { type: 'error'; message: string };
export const maxPrompt = 16_000;
export const maxFileSize = 40_000;
export const maxFiles = 250;
export const maxProjectSize = 1_200_000;
export const maxContextFiles = 4;
export function validFilePath(path: string) {
  return path.length > 0 && path.length <= 240 && path.split('/').every(part =>
    part.length > 0 && part !== '.' && part !== '..' && !/[\\<>:"|?*\x00-\x1f]/.test(part) && part === part.trim());
}
