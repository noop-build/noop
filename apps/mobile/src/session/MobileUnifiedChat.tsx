import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Linking, Text, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { setStringAsync } from 'expo-clipboard'
import { useRouteBot } from '../bots/use-route-bot'
import { colors } from '@noop-ui/mobile/theme/theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  editMobileNativeChatDraft,
  useMobileNativeChatDraft
} from './native-chat/composer/mobile-native-chat-draft-store'
import { unifiedChatHtml } from './unified-chat.generated'

const source = { html: unifiedChatHtml }

export function MobileUnifiedChat({
  client,
  threadId,
  keyboardInset,
  draftKey,
  onMic,
  recording,
  processing,
  onOpenFile,
  onFork
}: {
  client: RpcClient
  threadId: string
  keyboardInset: number
  draftKey: string | null
  onOpenFile: (path: string) => void
  onFork: (threadId: string) => void
  onMic?: () => void
  recording: boolean
  processing: boolean
}) {
  const theme = useMobileColorScheme()
  const micEnabled = Boolean(onMic)
  const bot = useRouteBot()
  const draft = useMobileNativeChatDraft(draftKey)
  const webDraft = useRef('')
  const web = useRef<WebView>(null)
  const unsubscribe = useRef<(() => void) | undefined>(undefined)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const deliver = (frame: unknown) => {
    web.current?.injectJavaScript(`window.receiveChat(${JSON.stringify(frame)});true`)
  }
  useEffect(() => () => unsubscribe.current?.(), [client])
  useEffect(() => {
    if (ready) deliver({ type: 'theme', theme })
  }, [ready, theme])

  useEffect(() => {
    if (ready && draft !== webDraft.current) {
      webDraft.current = draft
      deliver({ type: 'draft', text: draft })
    }
  }, [ready, draft])
  useEffect(() => {
    if (ready) deliver({ type: 'mic', enabled: micEnabled, recording, processing })
  }, [ready, micEnabled, recording, processing])

  async function receive(event: WebViewMessageEvent) {
    const message = JSON.parse(event.nativeEvent.data)
    const { type, id } = message
    try {
      if (type === 'ready') {
        const response = await client.sendRequest('chat.open', { threadId })
        if (!response.ok) throw new Error(response.error.message)
        deliver({ type: 'open', chat: { ...(response.result as object), name: bot?.name } })
        setReady(true)
      } else if (type === 'request') {
        const response = await client.sendRequest(
          'chat.request',
          {
            threadId,
            method: message.method,
            input: message.input
          },
          { failWhenDisconnected: true }
        )
        if (!response.ok) throw new Error(response.error.message)
        deliver({ type: 'reply', id, result: response.result })
      } else if (type === 'subscribe') {
        unsubscribe.current?.()
        unsubscribe.current = client.subscribe(
          'chat.subscribe',
          { threadId, cursor: message.cursor },
          deliver
        )
      } else if (type === 'unsubscribe') {
        unsubscribe.current?.()
        unsubscribe.current = undefined
      } else if (type === 'draft' && draftKey) {
        webDraft.current = message.text
        editMobileNativeChatDraft(draftKey, message.text)
      } else if (type === 'dictate') {
        onMic?.()
      } else if (type === 'fork' && typeof message.threadId === 'string') {
        onFork(message.threadId)
      } else if (type === 'file' && typeof message.path === 'string') {
        onOpenFile(message.path)
      } else if (type === 'link' && /^https?:\/\//i.test(message.url)) {
        await Linking.openURL(message.url)
      } else if (type === 'copy') {
        await setStringAsync(message.text)
      }
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      if (type === 'request') deliver({ type: 'reply', id, error: reason })
      else if (type === 'link' || type === 'copy') Alert.alert('Chat', reason)
      else setError(reason)
    }
  }

  return (
    <View
      style={{
        flex: 1,
        paddingBottom: keyboardInset,
        backgroundColor: theme === 'dark' ? '#202020' : colors.bgBase
      }}
    >
      {error ? (
        <Text style={{ padding: 16, color: colors.textPrimary }}>{error}</Text>
      ) : (
        <WebView
          ref={web}
          source={source}
          style={{ backgroundColor: colors.bgBase, opacity: ready ? 1 : 0 }}
          originWhitelist={['*']}
          onShouldStartLoadWithRequest={({ url }) => url === 'about:blank'}
          onLoadStart={() => {
            webDraft.current = ''
            setReady(false)
          }}
          onMessage={receive}
          onError={({ nativeEvent }) => setError(nativeEvent.description)}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          keyboardDisplayRequiresUserAction={false}
          hideKeyboardAccessoryView
          bounces={false}
          scrollEnabled={false}
        />
      )}
      {!ready && !error ? (
        <ActivityIndicator style={{ position: 'absolute', alignSelf: 'center', top: '45%' }} />
      ) : null}
    </View>
  )
}
