import type { Ref } from 'react'
import {
  TextInput,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type TextInputInstance
} from 'react-native'
import { colors } from '@noop-ui/mobile/theme/theme'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { composerInputStyles as styles } from '@noop-ui/mobile/text-field/composer-input-styles'
import { useInputFocus } from '@noop-ui/mobile/text-field/use-input-focus'

type FieldTextInputProps = Omit<
  TextInputProps,
  'style' | 'placeholderTextColor' | 'selectionColor'
> & {
  ref?: Ref<TextInputInstance>
  /** Size, padding and type; the edge and focus ring are the field's own. */
  style?: StyleProp<TextStyle>
}

// A field drawn on the TextInput itself, for boxes that set their own size.
export function FieldTextInput({
  style,
  onFocus,
  onBlur,
  ...inputProps
}: FieldTextInputProps): React.JSX.Element {
  useMobileColorScheme()
  const focus = useInputFocus({ onFocus, onBlur })
  return (
    <TextInput
      placeholderTextColor={colors.textMuted}
      selectionColor={colors.accent}
      {...inputProps}
      onFocus={focus.onFocus}
      onBlur={focus.onBlur}
      style={[styles.fieldInput, style, focus.focused && styles.focused]}
    />
  )
}
