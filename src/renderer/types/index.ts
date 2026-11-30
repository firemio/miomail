export interface Account {
  id: number
  name: string
  email: string
  imap_host: string
  imap_port: number
  imap_tls: number
  smtp_host: string
  smtp_port: number
  smtp_tls: number
  /** アカウントごとの署名(平文)。空文字 = 署名なし。 */
  signature: string
  created_at: string
}

export interface AccountInput {
  name: string
  email: string
  imap_host: string
  imap_port: number
  imap_tls: boolean
  smtp_host: string
  smtp_port: number
  smtp_tls: boolean
  imap_password: string
  smtp_password: string
  signature: string
}

export interface Folder {
  id: number
  account_id: number
  path: string
  name: string
  delimiter: string
  flags: string
  unread_count: number
  total_count: number
}

export interface Message {
  id: number
  account_id: number
  folder_id: number
  uid: number
  message_id: string
  subject: string
  from_address: string
  to_addresses: string
  cc_addresses: string
  date: string
  date_ts: number
  flags: string
  snippet: string
  has_attachments: number
}

export interface Attachment {
  id: number
  message_id: number
  filename: string
  mime_type: string
  size: number
  is_inline: number
}

export interface MessageFull extends Message {
  html_body: string
  text_body: string
  attachments: Attachment[]
}

/** Reference to attach: a local file (path) or a cached received attachment (attachmentId, for forwarding). */
export interface ComposeAttachmentRef {
  path?: string
  attachmentId?: number
}

export interface PickedFile {
  path: string
  name: string
  size: number
}

export interface ComposeData {
  from: string
  to: string
  cc?: string
  subject: string
  html: string
  text?: string
  inReplyTo?: string
  references?: string
  attachments?: ComposeAttachmentRef[]
}

export interface OutlookFolder {
  id: string
  displayName: string
  type: string
  unreadCount: number
  totalCount: number
}

export interface OutlookMessage {
  itemId: string
  subject: string
  from: string
  to: string
  date: string
  dateSent: string
  preview: string
  isRead: boolean
  isDraft: boolean
  hasAttachments: boolean
  importance: string
  parentFolderId: string
  size: number
  selected?: boolean
  html?: string
  text?: string
  internetMessageId?: string
}

export interface NewMailEvent {
  message: Message
  unread_count: number
}

export interface DemoMailEvent {
  type: 'received' | 'sent'
  /** デモのメールを足したフォルダー。本物のバックエンドでは null(メールは作らず、相棒の演出だけ)。 */
  folderId: number | null
  message: Pick<Message, 'from_address' | 'to_addresses' | 'subject'>
  unread_count: number
}

export interface UpdateStatus {
  available: boolean
  current_version: string
  latest_version: string | null
  notes: string | null
}

export interface AppBuildInfo {
  version: string
  buildId: string
  commit: string
  runtime: 'tauri' | 'preview'
}

export type JobKind = 'sync' | 'backfill' | 'prefetch' | 'vectorize' | 'model_download'

/** mail_job_progress コマンドの1件分。バックエンドIF契約で固定。 */
export interface JobProgress {
  kind: JobKind
  done: number
  total: number
  message: string
  /** unix秒 */
  updated_at: number
  active: boolean
}

export type SemanticState = 'off' | 'downloading' | 'ready' | 'error'

/** mail_semantic_status / mail_semantic_enable コマンドの戻り値。 */
export interface SemanticStatus {
  state: SemanticState
  model_size_mb: number
  error: string | null
  /** この環境で意味検索が使えるか(Windows ML が前提なので Windows のみ)。 */
  supported: boolean
}

// バックエンド(ort GetEpDevices)が実デバイスから動的に id を決めるため、
// 既知の候補を挙げつつ任意の文字列も許容する(表示キーとしてのみ使用)。
// 例: 'intel_npu' | 'amd_npu' | 'qnn_npu' | 'directml' | 'tensorrt' | 'migraphx'
//     | 'cuda' | 'gpu' | 'cpu' | 'engine'、GPU 複数枚時は 'directml-1' など。
export type AcceleratorId =
  | 'intel_npu'
  | 'amd_npu'
  | 'qnn_npu'
  | 'directml'
  | 'tensorrt'
  | 'cpu'
  | (string & {})

export type AcceleratorStatus = 'active' | 'available' | 'unavailable' | 'not_built'

/** mail_system_info コマンドのアクセラレータ1件分。バックエンドIF契約で固定。 */
export interface AcceleratorInfo {
  id: AcceleratorId
  label: string
  status: AcceleratorStatus
  note: string
}

/**
 * 実際にロードした Windows ML の素性。バックエンドIF契約で固定。
 * NPU/GPU が出ないときの原因切り分け(ハードが無いのか、掴んだDLLが違うのか)に使う。
 */
export interface RuntimeInfo {
  /** ONNX Runtime のバージョン(例: '1.24.6')。取得できなければ空文字。 */
  version: string
  /** 解決した onnxruntime.dll のフルパス。 */
  path: string
}

/** mail_system_info コマンドの戻り値。バックエンドIF契約で固定。 */
export interface SystemInfo {
  app_version: string
  os: string
  arch: string
  cpu_name: string
  /** Windows ML が見つからなければ null。 */
  runtime: RuntimeInfo | null
  accelerators: AcceleratorInfo[]
  semantic: SemanticStatus
}