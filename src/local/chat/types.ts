export type ConnState = 'offline' | 'connecting' | 'ready' | 'busy' | 'working' | 'waiting' | 'error';

export type ToolStatus = 'running' | 'pending' | 'done' | 'error' | 'denied';

export interface StoredTool {
  id: string;
  name: string;
  detail: string;
  status: ToolStatus | string;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  imageCount: number;
  thought: string | null;
  tools: StoredTool[];
  at: number;
}

export interface IdentityView {
  botName: string;
  cwd: string;
  profile: string;
}

export interface HermesChatState {
  state: ConnState;
  busy: boolean;
  identity: IdentityView;
  messages: StoredMessage[];
  hideOnBlur: boolean;
  supported: boolean;
}

export type ChatEvent =
  | { type: 'status'; state: ConnState }
  | { type: 'turn'; user: StoredMessage; assistant: StoredMessage }
  | { type: 'delta'; id: string; text: string }
  | { type: 'thought'; id: string; text: string }
  | { type: 'tool'; id: string; tool: StoredTool }
  | { type: 'info'; title: string | null; used: number | null; size: number | null }
  | { type: 'permission'; waiting: boolean; title: string; detail: string }
  | { type: 'done'; message: StoredMessage; stopReason: string }
  | { type: 'error'; message: string };

export interface ImageAttachment {
  mimeType: string;
  data: string;
}

export const IMAGE_LIMITS = {
  maxImages: 4,
  maxBytes: 8 * 1024 * 1024,
  mimes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
} as const;

export type ImageRejection = 'mime' | 'count' | 'size';

export function imageRejection(file: { type: string; size: number }, attached: number): ImageRejection | null {
  if (!(IMAGE_LIMITS.mimes as readonly string[]).includes(file.type)) return 'mime';
  if (attached >= IMAGE_LIMITS.maxImages) return 'count';
  if (file.size > IMAGE_LIMITS.maxBytes) return 'size';
  return null;
}

/** `data:image/png;base64,AAAA` → the pair the backend expects; anything else returns null. */
export function attachmentFromDataUrl(dataUrl: string): ImageAttachment | null {
  const match = /^data:(image\/[a-z+.-]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

export interface PermissionView {
  title: string;
  detail: string;
}

/** What the view has to redraw after one event. */
export type ChatDirty = 'none' | 'stream' | 'messages' | 'status' | 'permission' | 'info';

export class ChatModel {
  public messages: StoredMessage[] = [];
  public streamingId: string | null = null;
  public permission: PermissionView | null = null;
  public lastError: string | null = null;
  public info: { title: string | null; used: number | null; size: number | null } = { title: null, used: null, size: null };

  public load(messages: StoredMessage[]): ChatDirty {
    this.messages = messages.map((message) => ({ ...message, tools: message.tools.map((tool) => ({ ...tool })) }));
    this.streamingId = null;
    this.permission = null;
    this.lastError = null;
    return 'messages';
  }

  public get busy(): boolean {
    return this.streamingId !== null;
  }

  public apply(event: ChatEvent): ChatDirty {
    switch (event.type) {
      case 'status':
        return 'status';
      case 'turn':
        this.lastError = null;
        this.permission = null;
        this.messages.push(normalize(event.user), normalize(event.assistant));
        this.streamingId = event.assistant.id;
        return 'messages';
      case 'delta':
      case 'thought': {
        const message = this.find(event.id);
        if (!message || message.id !== this.streamingId) return 'none';
        if (event.type === 'delta') message.text += event.text;
        else message.thought = (message.thought ?? '') + event.text;
        return 'stream';
      }
      case 'tool': {
        const message = this.find(event.id);
        if (!message) return 'none';
        const index = message.tools.findIndex((tool) => tool.id === event.tool.id && tool.id !== '');
        if (index === -1) message.tools.push({ ...event.tool });
        else message.tools[index] = { ...event.tool };
        return 'stream';
      }
      case 'info':
        this.info = { title: event.title, used: event.used, size: event.size };
        return 'info';
      case 'permission':
        this.permission = event.waiting ? { title: event.title, detail: event.detail } : null;
        return 'permission';
      case 'done': {
        const index = this.messages.findIndex((message) => message.id === event.message.id);
        if (index === -1) this.messages.push(normalize(event.message));
        else this.messages[index] = normalize(event.message);
        this.streamingId = null;
        this.permission = null;
        return 'messages';
      }
      case 'error':
        this.lastError = event.message;
        return 'messages';
    }
  }

  private find(id: string | null): StoredMessage | null {
    if (id === null) return null;
    return this.messages.find((message) => message.id === id) ?? null;
  }
}

function normalize(message: StoredMessage): StoredMessage {
  return { ...message, text: message.text ?? '', thought: message.thought ?? null, imageCount: message.imageCount ?? 0, tools: (message.tools ?? []).map((tool) => ({ ...tool })) };
}

export interface ChatCopy {
  generalIdentity: string;
  states: Record<ConnState, string>;
  placeholder: string;
  send: string;
  stop: string;
  stopped: string;
  newChat: string;
  confirmClear: string;
  close: string;
  offline: string;
  reconnect: string;
  waiting: string;
  permissionFor: (title: string) => string;
  failed: string;
  imageRejected: Record<ImageRejection, string>;
  attachImage: string;
  dropHere: string;
  removeImage: string;
  imagePlaceholder: (count: number) => string;
  enterSend: string;
  shiftEnterNewline: string;
  escHide: string;
  copy: string;
  copied: string;
  thought: string;
  toolStates: Record<string, string>;
  unsupported: string;
}

const ZH: ChatCopy = {
  generalIdentity: '通用助手',
  states: { offline: '未连接', connecting: '连接中…', ready: '就绪', busy: '思考中…', working: '执行工具…', waiting: '等待桌宠审批…', error: '出错了' },
  placeholder: '问 Hermes 或派活给 Orca…（支持 Cmd+V 贴图）',
  send: '发送',
  stop: '停止',
  stopped: '（已停止生成）',
  newChat: '＋ 新对话',
  confirmClear: '确认清空？',
  close: '收起',
  offline: 'hermes acp 未连接 · 发送时自动重连',
  reconnect: '立即重连',
  waiting: '等待桌宠审批确认…',
  permissionFor: (title) => `Hermes 请求执行「${title}」，在桌宠确认卡上选择允许或拒绝。`,
  failed: '发送失败',
  imageRejected: { mime: '只支持 PNG、JPEG、WebP、GIF 图片', count: '最多附带 4 张图片', size: '单张图片不能超过 8 MB' },
  attachImage: '添加图片（或直接 Cmd+V 粘贴、拖入）',
  dropHere: '松开以附带图片发送给 Hermes',
  removeImage: '移除图片',
  imagePlaceholder: (count) => `［图片 ×${count}］`,
  enterSend: '发送',
  shiftEnterNewline: '换行',
  escHide: '收起',
  copy: '复制',
  copied: '已复制',
  thought: '思考过程',
  toolStates: { running: '进行中', pending: '等待审批', done: '完成', error: '失败', denied: '已拒绝' },
  unsupported: '这个功能目前只支持 macOS',
};

const EN: ChatCopy = {
  generalIdentity: 'General assistant',
  states: { offline: 'Not connected', connecting: 'Connecting…', ready: 'Ready', busy: 'Thinking…', working: 'Running tools…', waiting: 'Waiting for approval…', error: 'Something went wrong' },
  placeholder: 'Ask Hermes or hand work to Orca… (Cmd+V pastes an image)',
  send: 'Send',
  stop: 'Stop',
  stopped: '(stopped)',
  newChat: '＋ New chat',
  confirmClear: 'Clear it?',
  close: 'Hide',
  offline: 'hermes acp is not connected · reconnects on send',
  reconnect: 'Reconnect',
  waiting: 'Waiting for the desktop approval card…',
  permissionFor: (title) => `Hermes asks to run "${title}". Allow or deny it on the card above the cat.`,
  failed: 'Could not send',
  imageRejected: { mime: 'Only PNG, JPEG, WebP and GIF images', count: 'At most 4 images', size: 'Each image must be under 8 MB' },
  attachImage: 'Add an image (or Cmd+V / drop one here)',
  dropHere: 'Drop the image to attach it',
  removeImage: 'Remove image',
  imagePlaceholder: (count) => `[image ×${count}]`,
  enterSend: 'Send',
  shiftEnterNewline: 'New line',
  escHide: 'Hide',
  copy: 'Copy',
  copied: 'Copied',
  thought: 'Thinking',
  toolStates: { running: 'Running', pending: 'Awaiting approval', done: 'Done', error: 'Failed', denied: 'Denied' },
  unsupported: 'This feature is macOS only for now',
};

export function chatCopy(language: string): ChatCopy {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

export function identityLabel(identity: IdentityView, copy: ChatCopy): string {
  return identity.botName || copy.generalIdentity;
}

export function statusLabel(state: ConnState, identity: IdentityView, copy: ChatCopy): string {
  return `${copy.states[state]} · ${identityLabel(identity, copy)}`;
}
