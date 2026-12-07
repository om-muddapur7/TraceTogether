export type Participant = { id: string; name: string; online: boolean };
export type Message = {
  id: string; role: 'user' | 'assistant'; author: string | null; text: string;
};
export type RoomState = {
  controllerId: string;
  participants: Participant[];
  messages: Message[];
  partial: Message | null;
  failure: string | null;
};
export type Plan = 'pro' | 'studio';
export type Config = {
  clerkKey: string | null;
  demoModel: boolean;
  checkout: Record<Plan, boolean>;
};
export type Access = { room: string; participantId: string; credential: string };
export type Action =
  | { type: 'prompt'; text: string }
  | { type: 'handoff' }
  | { type: 'retry' };
export type ServerEvent =
  | { type: 'state'; state: RoomState }
  | { type: 'delta'; id: string; text: string }
  | { type: 'error'; message: string };
export const maxPrompt = 16_000;
