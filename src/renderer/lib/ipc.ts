import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import type {
  Account,
  AppBuildInfo,
  AccountInput,
  Folder,
  JobProgress,
  Message,
  MessageFull,
  ComposeData,
  DemoMailEvent,
  OutlookFolder,
  OutlookMessage,
  PickedFile,
  SemanticStatus,
  SystemInfo,
  UpdateStatus,
} from '../types'
import type { CharacterModInstallResult, CharacterModScanResult } from '../characters/types'
import { bridgeInvoke, isBridgeRuntime } from './bridge'
import { t } from './i18n'
import { mockApi } from './mockApi'

/** 本物のバックエンドがいるか。デスクトップ版(Tauri)と Web ブリッジの両方で true。
 *  false のときだけ、ブラウザープレビュー用のモックに切り替わる。 */
export const isTauriRuntime =
  isBridgeRuntime ||
  (typeof window !== 'undefined' &&
    (Boolean((window as any).__TAURI_INTERNALS__) || navigator.userAgent.includes('Tauri')))

/** コマンドの送り先。デスクトップ版は Tauri の IPC、Web ブリッジは HTTP。 */
type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>
const invoke: InvokeFn = isBridgeRuntime ? bridgeInvoke : (tauriInvoke as InvokeFn)

/**
 * 本物のバックエンドでの「動作デモ」。メールは作らない(利用者の受信トレイに偽のメールを
 * 足したり、本当に送ったりしない)。相棒の演出だけを、本物の送受信のときと同じ道筋
 * (App の `miomail:demo` の受け口)で流す。
 *
 * v2.1.30 までは何もしない空の関数で、ボタンを押しても設定が閉じるだけだった
 * (プレビュー用のモックにだけ中身があった)。
 */
function playDemoDelivery(type: DemoMailEvent['type']): DemoMailEvent {
  const payload: DemoMailEvent = {
    type,
    folderId: null,
    message: {
      from_address: 'MioMail',
      to_addresses: 'MioMail',
      subject: type === 'received' ? t('デモ受信') : t('デモ送信'),
    },
    unread_count: 0,
  }
  window.dispatchEvent(new CustomEvent('miomail:demo', { detail: payload }))
  return payload
}

const accountApi = isTauriRuntime
  ? {
      list: (): Promise<Account[]> => invoke('account_list'),
      create: (data: AccountInput): Promise<Account> => invoke('account_create', { data }),
      update: (id: number, data: AccountInput): Promise<void> => invoke('account_update', { id, data }),
      test: (data: AccountInput): Promise<{ imap: boolean; smtp: boolean }> =>
        invoke('account_test', { data }),
      delete: (id: number): Promise<void> => invoke('account_delete', { id }),
    }
  : mockApi.account

const mailApi = isTauriRuntime
  ? {
      syncFolders: (accountId: number): Promise<Folder[]> =>
        invoke('mail_sync_folders', { accountId }),
      listFolders: (accountId: number): Promise<Folder[]> =>
        invoke('mail_list_folders', { accountId }),
      syncMessages: (accountId: number, folderId: number): Promise<void> =>
        invoke('mail_sync_messages', { accountId, folderId }),
      createFolder: (accountId: number, name: string, parentId?: number): Promise<Folder[]> =>
        invoke('mail_create_folder', { accountId, name, parentId: parentId ?? null }),
      renameFolder: (folderId: number, newName: string): Promise<Folder[]> =>
        invoke('mail_rename_folder', { folderId, newName }),
      deleteFolder: (folderId: number): Promise<Folder[]> =>
        invoke('mail_delete_folder', { folderId }),
      getMessages: (folderId: number, offset: number, limit: number): Promise<Message[]> =>
        invoke('mail_get_messages', { folderId, offset, limit }),
      getMessage: (messageId: number): Promise<MessageFull> =>
        invoke('mail_get_message', { messageId }),
      markRead: (messageId: number, read: boolean): Promise<void> =>
        invoke('mail_mark_read', { messageId, read }),
      delete: (messageId: number): Promise<void> => invoke('mail_delete', { messageId }),
      search: (accountId: number, query: string): Promise<Message[]> =>
        invoke('mail_search', { accountId, query }),
      semanticSearch: (accountId: number, query: string): Promise<Message[]> =>
        invoke('mail_semantic_search', { accountId, query }),
      demoReceive: async (): Promise<DemoMailEvent | null> => playDemoDelivery('received'),
      demoSend: async (): Promise<{ to: string; subject: string } | null> => {
        const { message } = playDemoDelivery('sent')
        return { to: message.to_addresses, subject: message.subject }
      },
    }
  : mockApi.mail

const composeApi = isTauriRuntime
  ? {
      send: (data: ComposeData): Promise<void> => invoke('compose_send', { data }),
    }
  : mockApi.compose

const attachmentApi = isTauriRuntime
  ? {
      pickFiles: (): Promise<PickedFile[]> => invoke('compose_pick_files'),
      save: (attachmentId: number): Promise<string | null> =>
        invoke('attachment_save', { attachmentId }),
      saveAll: (messageId: number): Promise<string | null> =>
        invoke('attachment_save_all', { messageId }),
      open: (attachmentId: number): Promise<void> =>
        invoke('attachment_open', { attachmentId }),
    }
  : mockApi.attachment

const importApi = isTauriRuntime
  ? {
      outlookFolders: (): Promise<OutlookFolder[]> => invoke('import_outlook_folders'),
      outlookMessages: (folderId: string): Promise<OutlookMessage[]> =>
        invoke('import_outlook_messages', { folderId }),
      outlookBody: (itemId: string): Promise<any> => invoke('import_outlook_body', { itemId }),
      save: (accountId: number, folderId: number, items: any[]): Promise<{ imported: number }> =>
        invoke('import_save', { accountId, folderId, items }),
    }
  : mockApi.import

const appApi = isTauriRuntime
  ? {
      minimize: () => invoke('app_minimize'),
      maximize: () => invoke('app_maximize'),
      close: () => invoke('app_close'),
      isMaximized: (): Promise<boolean> => invoke('app_is_maximized'),
      showMainWindow: (): Promise<void> => invoke('app_show_main_window'),
      quit: (): Promise<void> => invoke('app_quit'),
      getBuildInfo: (): Promise<AppBuildInfo> => invoke('app_get_build_info'),
      updateCheck: (): Promise<UpdateStatus> => invoke('update_check'),
      updateInstall: (): Promise<void> => invoke('update_install'),
    }
  : mockApi.app

const characterModsApi = isTauriRuntime
  ? {
      list: (): Promise<CharacterModScanResult> => invoke('character_mod_list'),
      readAsset: (
        modId: string,
        revision: string,
        assetKey: string
      ): Promise<ArrayBuffer | Uint8Array | number[]> =>
        invoke('character_mod_read_asset', { modId, revision, assetKey }),
      openFolder: (): Promise<void> => invoke('character_mod_open_folder'),
      installArchive: (): Promise<CharacterModInstallResult | null> =>
        invoke('character_mod_install_archive'),
    }
  : {
      // ブラウザープレビューでは同梱の既定MODだけを静的バンドルから供給する。
      // 3Dモデルなど数MBあるので、本物のバックエンドがいる経路(デスクトップ版・
      // Webブリッジ)では読み込まれないよう、必要になってから取りに行く。
      list: async (): Promise<CharacterModScanResult> =>
        (await import('../characters/browserBuiltinMods')).browserBuiltinScan(),
      readAsset: async (
        modId: string,
        _revision: string,
        assetKey: string
      ): Promise<ArrayBuffer | Uint8Array | number[]> =>
        (await import('../characters/browserBuiltinMods')).browserBuiltinAssetBytes(modId, assetKey),
      openFolder: async (): Promise<void> => {
        throw new Error('MODフォルダーはデスクトップ版から開けます。')
      },
      installArchive: async (): Promise<CharacterModInstallResult | null> => {
        throw new Error('MODの追加はデスクトップ版で利用できます。')
      },
    }

const jobsApi = isTauriRuntime
  ? {
      progress: (accountId: number): Promise<JobProgress[]> =>
        invoke('mail_job_progress', { accountId }),
    }
  : mockApi.jobs

const semanticApi = isTauriRuntime
  ? {
      status: (): Promise<SemanticStatus> => invoke('mail_semantic_status'),
      enable: (): Promise<SemanticStatus> => invoke('mail_semantic_enable'),
    }
  : mockApi.semantic

const systemApi = isTauriRuntime
  ? {
      info: (): Promise<SystemInfo> => invoke('mail_system_info'),
    }
  : mockApi.system

export const api = {
  account: accountApi,
  mail: mailApi,
  compose: composeApi,
  attachment: attachmentApi,
  import: importApi,
  app: appApi,
  characterMods: characterModsApi,
  jobs: jobsApi,
  semantic: semanticApi,
  system: systemApi,
}
