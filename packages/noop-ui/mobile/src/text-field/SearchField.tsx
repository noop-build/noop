import { useEffect, useRef } from 'react'
import {
  StyleSheet,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
  type TextInputInstance
} from 'react-native'
import { Search, X } from 'lucide-react-native'
import { IconButton } from '../IconButton'
import { colors, spacing } from '../theme/theme'
import { useTheme } from '../theme/use-theme'
import { TextField } from './TextField'
import { runAfterInteractions } from '../platform/after-interactions'

// Delay focus until opening chrome settles; native autoFocus alone often shows caret without iOS/Android keyboard.
const SEARCH_AUTO_FOCUS_DELAY_MS = 120

type SearchFieldProps = {
  value: string
  onChangeText: (text: string) => void
  placeholder: string
  onClear?: () => void
  /** Override clear-button visibility (default: value is non-empty). */
  showClear?: boolean
  /** The clear button's spoken name, e.g. "Clear search". */
  clearLabel: string
  autoFocus?: boolean
  /** Re-run delayed focus when this identity changes (e.g. each time search opens). */
  focusKey?: unknown
  returnKeyType?: TextInputProps['returnKeyType']
  onSubmitEditing?: TextInputProps['onSubmitEditing']
  onBlur?: TextInputProps['onBlur']
  onFocus?: TextInputProps['onFocus']
  editable?: boolean
  accessibilityLabel?: string
  style?: StyleProp<ViewStyle>
}

export function SearchField({
  value,
  onChangeText,
  placeholder,
  onClear,
  showClear,
  clearLabel,
  autoFocus = false,
  focusKey,
  returnKeyType = 'search',
  onSubmitEditing,
  onBlur,
  onFocus,
  editable = true,
  accessibilityLabel,
  style
}: SearchFieldProps) {
  useTheme()
  const inputRef = useRef<TextInputInstance>(null)
  const clearVisible = showClear ?? value.length > 0

  useEffect(() => {
    if (!autoFocus || !editable) {
      return
    }

    let timeout: ReturnType<typeof setTimeout> | undefined
    // Wait for press/layout completion before focusing so soft keyboard appears.
    const task = runAfterInteractions(() => {
      timeout = setTimeout(() => {
        inputRef.current?.focus()
      }, SEARCH_AUTO_FOCUS_DELAY_MS)
    })

    return () => {
      task.cancel()
      if (timeout) {
        clearTimeout(timeout)
      }
    }
  }, [autoFocus, editable, focusKey])

  function handleClear() {
    if (onClear) {
      onClear()
    } else {
      onChangeText('')
    }
    // Clear chip steals focus; restore it so typing can continue without another tap.
    requestAnimationFrame(() => {
      inputRef.current?.focus()
    })
  }

  return (
    <TextField
      inputRef={inputRef}
      leading={<Search size={16} color={colors.textMuted} />}
      trailing={
        clearVisible ? (
          // Pull the target into the field's end padding so the disc sits near the edge.
          <View style={styles.clear}>
            <IconButton icon={X} label={clearLabel} onPress={handleClear} />
          </View>
        ) : undefined
      }
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      autoCapitalize="none"
      autoCorrect={false}
      // Still request native auto-focus; the delayed ref focus is the reliable path.
      autoFocus={autoFocus}
      showSoftInputOnFocus
      editable={editable}
      returnKeyType={returnKeyType}
      onSubmitEditing={onSubmitEditing}
      onBlur={onBlur}
      onFocus={onFocus}
      style={style}
      clearButtonMode="never"
      accessibilityLabel={accessibilityLabel ?? placeholder}
    />
  )
}

const styles = StyleSheet.create({
  clear: { marginRight: -spacing.sm }
})
