export type ConnState = 'offline' | 'connecting' | 'ready' | 'busy' | 'working' | 'waiting' | 'error';
export type ToolStatus = 'running' | 'pending' | 'done' | 'error' | 'denied';

export interface StoredTool {
  id: string;
  name: string;
  detail: string;
  status: ToolStatus | string;
}

export interface StoredAttachment {
  kind: 'image' | 'file';
  name: string;
  extension: string;
  size: number;
  path?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  imageCount: number;
  attachments: StoredAttachment[];
  thought: string | null;
  tools: StoredTool[];
  at: number;
}

export interface ChatChoice { id: string; name: string }
export type ChatBackend = 'hermes' | 'orca';
export interface OrcaBot {
  id: string; name: string; agent: string; paused: boolean; specialty: string | null;
  chatCount: number; hasHome: boolean;
}
export interface OrcaChat {
  id: string; title: string; home: boolean; closed: boolean; lastActivityAt: number; lastTurnState: string;
}
export interface ChatNotice { code: string; message: string; canOpen: boolean }
export interface IdentityView { botName: string; cwd: string; profile: string }

export interface HermesModelChoice {
  id: string;
  name: string;
  provider: string;
  description: string;
}

export interface HermesModeChoice { id: string; name: string; description: string }
export interface HermesConfigOption {
  id: string;
  currentValue: string;
  options: Array<{ value: string; name: string }>;
}

export interface HermesSessionControls {
  currentModelId: string;
  availableModels: HermesModelChoice[];
  currentModeId: string;
  availableModes: HermesModeChoice[];
  configOptions: HermesConfigOption[];
  source: 'cached' | 'live' | string;
}

export interface ChatWindowConfig {
  width: number;
  heightMode: 'auto' | 'manual' | string;
  height?: number | null;
}

export interface HermesSessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  current: boolean;
}

export interface ChatState {
  backend: ChatBackend;
  generation: number;
  revision: number;
  state: ConnState;
  busy: boolean;
  streamingId?: string | null;
  permission?: PermissionView | null;
  identity: IdentityView;
  messages: StoredMessage[];
  hideOnBlur: boolean;
  supported: boolean;
  locale?: string;
  bots?: OrcaBot[];
  profiles?: ChatChoice[];
  general?: boolean;
  hotkey?: string;
  controls: HermesSessionControls;
  window: ChatWindowConfig;
  recentModels: string[];
  recentCwds: string[];
  recentSessions: HermesSessionSummary[];
  chats: OrcaChat[];
  selectedBotId: string | null;
  selectedSessionId: string | null;
  canCancel: boolean;
  notice: ChatNotice | null;
}

export type HermesChatState = ChatState;

export type ChatEvent =
  | { type: 'replace'; snapshot: ChatState }
  | { type: 'restoreDraft'; text: string; images: ImageAttachment[]; files: FileDescriptor[]; message: string; rollbackIds: string[] }
  | { type: 'notice'; notice: ChatNotice | null }
  | { type: 'status'; state: ConnState }
  | { type: 'turn'; user: StoredMessage; assistant: StoredMessage }
  | { type: 'delta'; id: string; text: string }
  | { type: 'thought'; id: string; text: string }
  | { type: 'tool'; id: string; tool: StoredTool }
  | { type: 'info'; title: string | null; used: number | null; size: number | null }
  | { type: 'permission'; waiting: boolean; title: string; detail: string; askId: number | null }
  | { type: 'done'; message: StoredMessage; stopReason: string }
  | { type: 'error'; message: string };

export interface ImageAttachment {
  mimeType: string;
  data: string;
  name?: string;
  size?: number;
  path?: string;
  width?: number;
  height?: number;
}

export interface FileDescriptor {
  name: string;
  extension: string;
  size: number;
  mimeType: string;
  path: string;
  uri: string;
}

export type PendingAttachment =
  | ({ kind: 'image'; name: string; size: number; extension: string } & ImageAttachment)
  | ({ kind: 'file' } & FileDescriptor);

export const IMAGE_LIMITS = {
  maxImages: 4,
  maxBytes: 8 * 1024 * 1024,
  mimes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
} as const;
export const FILE_LIMIT = 8;
export const INLINE_FILE_BYTES = 512 * 1024;

export type ImageRejection = 'mime' | 'count' | 'size';

export function imageRejection(file: { type: string; size: number }, attached: number): ImageRejection | null {
  if (!(IMAGE_LIMITS.mimes as readonly string[]).includes(file.type)) return 'mime';
  if (attached >= IMAGE_LIMITS.maxImages) return 'count';
  if (file.size > IMAGE_LIMITS.maxBytes) return 'size';
  return null;
}

export function attachmentFromDataUrl(dataUrl: string): ImageAttachment | null {
  const match = /^data:(image\/[a-z+.-]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isBinaryFile(file: { mimeType?: string; extension?: string }): boolean {
  if (file.mimeType === 'image/svg+xml') return false;
  if (file.mimeType && file.mimeType !== 'application/octet-stream') {
    return !file.mimeType.startsWith('text/') && !/json|xml|typescript|javascript|yaml|toml|sql/.test(file.mimeType);
  }
  return !['txt', 'md', 'markdown', 'json', 'csv', 'log', 'rs', 'py', 'js', 'mjs', 'ts', 'tsx', 'css', 'html', 'xml', 'yaml', 'yml', 'toml', 'sh'].includes((file.extension ?? '').toLowerCase());
}

export function shortCwd(identity: IdentityView, general: boolean): string {
  if (general) return '~';
  if (identity.botName) return identity.botName;
  const parts = identity.cwd.split('/').filter(Boolean);
  if (parts.length < 2) return parts[0] ?? identity.cwd;
  return `…/${parts.at(-2)}/${parts.at(-1)}`;
}

export interface PermissionView { title: string; detail: string; askId: number | null }
export type ChatDirty = 'none' | 'stream' | 'messages' | 'status' | 'permission' | 'info';

export class ChatModel {
  public messages: StoredMessage[] = [];
  public streamingId: string | null = null;
  public permission: PermissionView | null = null;
  public lastError: string | null = null;
  public info: { title: string | null; used: number | null; size: number | null } = { title: null, used: null, size: null };

  public load(messages: StoredMessage[], streamingId: string | null = null, permission: PermissionView | null = null): ChatDirty {
    this.messages = messages.map(normalize);
    this.streamingId = streamingId;
    this.permission = permission ? { ...permission } : null;
    this.lastError = null;
    return 'messages';
  }

  public get busy(): boolean { return this.streamingId !== null; }

  public rollback(ids: readonly string[]): boolean {
    if (!ids.length) return false;
    const rollback = new Set(ids);
    const previousLength = this.messages.length;
    this.messages = this.messages.filter((message) => !rollback.has(message.id));
    if (this.streamingId && rollback.has(this.streamingId)) this.streamingId = null;
    this.permission = null;
    return this.messages.length !== previousLength;
  }

  public apply(event: ChatEvent): ChatDirty {
    switch (event.type) {
      case 'replace':
      case 'notice':
      case 'restoreDraft': return 'none';
      case 'status': return 'status';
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
        if (event.waiting) this.permission = { title: event.title, detail: event.detail, askId: event.askId ?? null };
        else if (this.permission && this.permission.askId === (event.askId ?? null)) this.permission = null;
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
        this.permission = null;
        return 'messages';
    }
  }

  private find(id: string | null): StoredMessage | null {
    if (id === null) return null;
    return this.messages.find((message) => message.id === id) ?? null;
  }
}

function normalize(message: StoredMessage): StoredMessage {
  return {
    ...message,
    text: message.text ?? '',
    thought: message.thought ?? null,
    imageCount: message.imageCount ?? 0,
    attachments: (message.attachments ?? []).map((attachment) => ({ ...attachment })),
    tools: (message.tools ?? []).map((tool) => ({ ...tool })),
  };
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
  orcaOffline: string;
  reconnect: string;
  waiting: string;
  permissionFor: (title: string) => string;
  failed: string;
  imageRejected: Record<ImageRejection, string>;
  attachImage: string;
  attachFiles: string;
  dropHere: string;
  removeImage: string;
  removeAttachment: string;
  imagePlaceholder: (count: number) => string;
  enterSend: string;
  shiftEnterNewline: string;
  escHide: string;
  copy: string;
  copied: string;
  copyFailed: string;
  customIdentity: string;
  botSelectLabel: string;
  hotkeyToggle: string;
  pin: string;
  unpin: string;
  dragHint: string;
  thought: string;
  toolStates: Record<string, string>;
  taskStatuses: { running: string; pending: string };
  unsupported: string;
  directory: string;
  selectDirectory: string;
  chooseModel: string;
  searchModels: string;
  currentModel: string;
  recentModels: string;
  recentDirectories: string;
  noModels: string;
  modelUnknown: string;
  switching: string;
  busySwitch: string;
  approval: string;
  modeNames: Record<string, string>;
  modeDetails: Record<string, string>;
  sensitiveNote: string;
  largeFile: string;
  binaryFile: string;
  folderDrop: string;
  duplicateAttachment: string;
  fileCount: string;
  resetSize: string;
  cachedControls: string;
  hermesTool: string;
  orcaTool: string;
  refreshChats: string;
  openInOrca: string;
  selectBot: string;
  selectChat: string;
  paused: string;
  noBots: string;
  noChats: string;
  orcaPlaceholder: string;
  orcaDrop: string;
  pathOnly: string;
  externalBusy: string;
  stoppedWaiting: string;
  newContent: (count: number) => string;
  allow: string;
  deny: string;
  answerPermissionFailed: string;
  usageTitle: (used: number, size: number) => string;
  escBusy: string;
  escDraft: string;
  revealInFinder: string;
  copyPath: string;
  pathUnavailable: string;
  currentSession: string;
  archivedSession: string;
  recentSessions: string;
  searchTargets: string;
  imageUnavailable: string;
  closePreview: string;
}

const ZH: ChatCopy = {
  generalIdentity: '通用助手',
  states: { offline: '未连接', connecting: '连接中…', ready: '就绪', busy: '思考中…', working: '执行工具…', waiting: '等待桌宠审批…', error: '出错了' },
  placeholder: '问 Hermes，或 Cmd+V 贴图…', send: '发送', stop: '停止', stopped: '（已停止生成）', newChat: '＋ 新对话', confirmClear: '确认清空？', close: '收起',
  offline: 'hermes acp 未连接 · 发送时自动重连', orcaOffline: 'Orca 未连接或返回错误', reconnect: '立即重连', waiting: '等待桌宠审批确认…',
  permissionFor: (title) => `Hermes 请求执行「${title}」，在桌宠确认卡上选择允许或拒绝。`, failed: '操作失败',
  imageRejected: { mime: '只支持 PNG、JPEG、WebP、GIF 图片', count: '最多附带 4 张图片', size: '单张图片不能超过 8 MB' },
  attachImage: '添加图片（或直接 Cmd+V 粘贴、拖入）', attachFiles: '添加文件', dropHere: '松开以附带文件发送给 Hermes', removeImage: '移除图片', removeAttachment: '移除附件',
  imagePlaceholder: (count) => `［图片 ×${count}］`, enterSend: '发送', shiftEnterNewline: '换行', escHide: '收起', copy: '复制', copied: '已复制', copyFailed: '复制失败',
  customIdentity: '自定义目录', botSelectLabel: '切换 Hermes 身份', hotkeyToggle: '唤起', pin: '钉住窗口（失焦不自动收起）', unpin: '取消钉住（失焦自动收起）', dragHint: '拖动移动窗口 · 双击空白恢复默认尺寸',
  thought: '思考过程', toolStates: { running: '进行中', pending: '等待审批', done: '完成', error: '失败', denied: '已拒绝' }, taskStatuses: { running: '任务执行中…', pending: '等待审批中…' }, unsupported: '这个功能目前只支持 macOS',
  directory: '切换当前目录', selectDirectory: '选择本地目录…', chooseModel: '切换模型', searchModels: '搜索模型、provider 或完整 ID…', currentModel: '当前模型', recentModels: '最近使用', recentDirectories: '最近目录', noModels: '无匹配模型', modelUnknown: '未识别', switching: '切换中…', busySwitch: '本轮结束后可切换',
  approval: '编辑审批', modeNames: { default: '询问', accept_edits: '自动同意编辑', dont_ask: '免询问' },
  modeDetails: { default: '编辑前询问', accept_edits: '自动允许工作区/临时目录编辑', dont_ask: '本会话尽量不询问编辑' }, sensitiveNote: '敏感路径仍询问',
  largeFile: '大文件：仅内联前 512 KiB 或按路径读取', binaryFile: '仅路径 / 不内联', folderDrop: '拖入文件夹请从左下角目录芯片切换工作目录', duplicateAttachment: '这个文件已经在附件里了', fileCount: '最多附带 8 个普通文件', resetSize: '已恢复 408px 默认宽度与自动长高', cachedControls: '连接后刷新',
  hermesTool: 'Hermes', orcaTool: 'Orca', refreshChats: '↻ 刷新', openInOrca: '在 Orca 打开', selectBot: '选择 Orca Bot', selectChat: '选择已有会话', paused: '已暂停', noBots: '未发现 Orca Bot', noChats: '没有未关闭会话', orcaPlaceholder: '给 Orca Bot 发消息；附件以本地路径发送…', orcaDrop: '松开以本地路径附带文件', pathOnly: '仅发送本地路径', externalBusy: 'Orca 正在执行；可刷新进度或在 Orca 打开', stoppedWaiting: '（已停止等待；Orca 侧可能仍在运行）',
  newContent: (count) => `↓ ${count ? `${count} 条` : ''}新内容`, allow: '允许', deny: '拒绝', answerPermissionFailed: '审批已失效或已处理', usageTitle: (used, size) => `上下文 ${used}/${size}`, escBusy: '生成或审批中，Esc 不收起窗口', escDraft: '有草稿：3 秒内再按 Esc 才收起，草稿不会清空', revealInFinder: '在 Finder 显示', copyPath: '复制路径', pathUnavailable: '本地路径不存在或不可读', currentSession: '当前', archivedSession: '归档', recentSessions: '最近会话', searchTargets: '搜索 Bot、会话或标题…', imageUnavailable: '图片路径不存在或不可读', closePreview: '关闭原图预览',
};

const EN: ChatCopy = {
  generalIdentity: 'General assistant',
  states: { offline: 'Not connected', connecting: 'Connecting…', ready: 'Ready', busy: 'Thinking…', working: 'Running tools…', waiting: 'Waiting for approval…', error: 'Something went wrong' },
  placeholder: 'Ask Hermes… (Cmd+V pastes an image)', send: 'Send', stop: 'Stop', stopped: '(stopped)', newChat: '＋ New chat', confirmClear: 'Clear it?', close: 'Hide',
  offline: 'hermes acp is not connected · reconnects on send', orcaOffline: 'Orca is offline or returned an error', reconnect: 'Reconnect', waiting: 'Waiting for the desktop approval card…',
  permissionFor: (title) => `Hermes asks to run "${title}". Allow or deny it on the card above the cat.`, failed: 'Operation failed',
  imageRejected: { mime: 'Only PNG, JPEG, WebP and GIF images', count: 'At most 4 images', size: 'Each image must be under 8 MB' },
  attachImage: 'Add an image (or Cmd+V / drop one here)', attachFiles: 'Add files', dropHere: 'Drop files to attach them', removeImage: 'Remove image', removeAttachment: 'Remove attachment',
  imagePlaceholder: (count) => `[image ×${count}]`, enterSend: 'Send', shiftEnterNewline: 'New line', escHide: 'Hide', copy: 'Copy', copied: 'Copied', copyFailed: 'Copy failed',
  customIdentity: 'Custom folder', botSelectLabel: 'Switch Hermes identity', hotkeyToggle: 'Toggle', pin: 'Pin window (stay open on blur)', unpin: 'Unpin window (hide on blur)', dragHint: 'Drag to move · double-click empty space to reset size',
  thought: 'Thinking', toolStates: { running: 'Running', pending: 'Awaiting approval', done: 'Done', error: 'Failed', denied: 'Denied' }, taskStatuses: { running: 'Running task…', pending: 'Awaiting approval…' }, unsupported: 'This feature is macOS only for now',
  directory: 'Switch working directory', selectDirectory: 'Choose local folder…', chooseModel: 'Switch model', searchModels: 'Search model, provider or full ID…', currentModel: 'Current model', recentModels: 'Recently used', recentDirectories: 'Recent folders', noModels: 'No matching models', modelUnknown: 'Not identified', switching: 'Switching…', busySwitch: 'Available after this turn',
  approval: 'Edit approval', modeNames: { default: 'Ask', accept_edits: 'Accept edits', dont_ask: 'Do not ask' },
  modeDetails: { default: 'Ask before edits', accept_edits: 'Allow workspace and temporary edits', dont_ask: 'Minimize edit questions this session' }, sensitiveNote: 'Sensitive paths still require approval',
  largeFile: 'Large file: first 512 KiB inline or read by path', binaryFile: 'Path only / not inlined', folderDrop: 'To use a folder, switch the working directory from the directory chip', duplicateAttachment: 'This file is already attached', fileCount: 'At most 8 regular files', resetSize: 'Restored 408px width and automatic height', cachedControls: 'Refresh after connecting',
  hermesTool: 'Hermes', orcaTool: 'Orca', refreshChats: '↻ Refresh', openInOrca: 'Open in Orca', selectBot: 'Select an Orca Bot', selectChat: 'Select an existing chat', paused: 'Paused', noBots: 'No Orca Bots found', noChats: 'No open chats', orcaPlaceholder: 'Message an Orca Bot; attachments are sent as local paths…', orcaDrop: 'Drop to attach local file paths', pathOnly: 'Local path only', externalBusy: 'Orca is working; refresh or open in Orca', stoppedWaiting: '(stopped waiting; Orca may still be running)',
  newContent: (count) => `↓ ${count ? `${count} ` : ''}new`, allow: 'Allow', deny: 'Deny', answerPermissionFailed: 'Approval is stale or already resolved', usageTitle: (used, size) => `Context ${used}/${size}`, escBusy: 'Busy: Escape will not hide this window', escDraft: 'Draft kept: press Escape again within 3s to hide', revealInFinder: 'Reveal in Finder', copyPath: 'Copy path', pathUnavailable: 'Local path is missing or unreadable', currentSession: 'Current', archivedSession: 'Archived', recentSessions: 'Recent sessions', searchTargets: 'Search bots, chats or titles…', imageUnavailable: 'Image path is missing or unreadable', closePreview: 'Close image preview',
};

export function chatCopy(language: string): ChatCopy { return language.toLowerCase().startsWith('zh') ? ZH : EN; }
export function identityLabel(identity: IdentityView, copy: ChatCopy): string { return identity.botName || copy.generalIdentity; }
export function statusLabel(state: ConnState, identity: IdentityView, copy: ChatCopy): string { return `${copy.states[state]} · ${identityLabel(identity, copy)}`; }
