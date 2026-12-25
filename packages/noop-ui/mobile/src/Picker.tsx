import { useState, type ReactNode } from 'react'
import { View, Text } from 'react-native'
import { colors, spacing, typography } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'
import { Sheet } from './sheet/Sheet'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListGroup, ListRow } from './list/ListGroup'
import { SearchField } from './text-field/SearchField'

export type PickerOption<T extends string = string> = {
  value: T
  label: string
  subtitle?: string
  disabled?: boolean
  renderIcon?: (selected: boolean) => ReactNode
}

type Props<T extends string = string> = {
  visible: boolean
  title: string
  subtitle?: string
  options: PickerOption<T>[]
  selected: T
  onSelect: (value: T) => void
  onLongSelect?: (value: T) => void
  onClose: () => void
  onAfterClose?: () => void
  zIndex?: number
  /** Shows a search field over the options. */
  search?: { placeholder: string; clearLabel: string }
}

type PickerContentProps<T extends string = string> = Pick<
  Props<T>,
  'options' | 'selected' | 'onSelect' | 'onLongSelect' | 'onClose' | 'search'
>

export function Picker<T extends string = string>({
  visible,
  title,
  subtitle,
  options,
  selected,
  onSelect,
  onLongSelect,
  onClose,
  onAfterClose,
  zIndex,
  search
}: Props<T>) {
  useTheme()
  return (
    <Sheet visible={visible} onClose={onClose} onAfterClose={onAfterClose} zIndex={zIndex}>
      <View style={styles.header}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>

      <PickerContent
        options={options}
        selected={selected}
        onSelect={onSelect}
        onLongSelect={onLongSelect}
        onClose={onClose}
        search={search}
      />
    </Sheet>
  )
}

function PickerContent<T extends string = string>({
  options,
  selected,
  onSelect,
  onLongSelect,
  onClose,
  search
}: PickerContentProps<T>) {
  useTheme()
  const [query, setQuery] = useState('')
  const visibleOptions = search
    ? options.filter((option) =>
        `${option.label} ${option.subtitle ?? ''}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())
      )
    : options
  // Put option rows in shown child; a closed Sheet returns null, avoiding hidden-content rebuilds on parent renders.
  const hasIcons = visibleOptions.some((opt) => opt.renderIcon !== undefined)
  return (
    <View style={styles.content}>
      {search ? (
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={search.placeholder}
          clearLabel={search.clearLabel}
        />
      ) : null}
      <ListGroup separatorInset={hasIcons ? LIST_LEADING_INSET : LIST_ROW_PADDING}>
        {visibleOptions.map((opt) => {
          const isSelected = opt.value === selected
          return (
            <ListRow
              key={opt.value}
              title={opt.label}
              subtitle={opt.subtitle}
              leading={opt.renderIcon?.(isSelected)}
              selected={isSelected}
              disabled={opt.disabled}
              accessibilityRole="button"
              onPress={() => {
                onSelect(opt.value)
                onClose()
              }}
              onLongPress={
                onLongSelect
                  ? () => {
                      onLongSelect(opt.value)
                      onClose()
                    }
                  : undefined
              }
            />
          )
        })}
      </ListGroup>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  header: {
    paddingHorizontal: LIST_ROW_PADDING,
    paddingBottom: spacing.sm
  },
  title: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.textSecondary
  },
  subtitle: {
    fontSize: typography.metaSize,
    color: colors.textMuted,
    marginTop: 2
  },
  content: {
    gap: spacing.sm
  }
}))
