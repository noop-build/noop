# Noop UI for mobile: design rules

Status: in use by `apps/mobile`. The sources are in `src/`.

## Using it

There is no package build and no barrel file. `apps/mobile` imports each module by path through
the alias `@noop-ui/mobile/<path>`, which maps to `src/<path>`:

```ts
import { Button } from '@noop-ui/mobile/Button'
import { colors, spacing } from '@noop-ui/mobile/theme/theme'
```

The alias is set in three places in `apps/mobile`: `tsconfig.json` (`paths`), `metro.config.js`
(`resolver.resolveRequest`) and `vitest.config.ts` (`resolve.alias`). The same three files send this
library's bare imports (`react`, `react-native` and the other runtime packages) to
`apps/mobile/node_modules`, so the app runs one React and one React Native. Expo's own tsconfig
path support is off in `app.config.js`, because the TypeScript paths point at type files.

The library uses only packages the app already has: `react`, `react-native`, Reanimated, Gesture
Handler, Safe Area Context, `react-native-svg`, `expo-haptics` and `lucide-react-native`.

This is the React Native member of Noop UI, next to React for the web (`../src`) and Rust/GPUI
for Desktop (`../native`). The three share role names, component names and behavior. They do not
share component code. Plain TypeScript logic with no DOM can be shared with `../src`.

A component belongs here when it takes data and callbacks and knows nothing about the app: no
navigation, RPC, storage, translation catalog or feature state. The app passes user-visible text in.

## Color is a theme choice

Components never name a color, only a role. A theme gives every role a value, so an app or a
person can change the look without touching a component.

A theme has two independent choices:

- **Base**: surfaces, text, borders and status colors. `light` and `dark` exist now. `warm` and
  `dim` are Desktop and web bases that mobile can add under the same names.
- **Accent**: one color family, picked separately from the base.

An accent is a set of values for each of light and dark, not one hex code:

| Role | Use |
|---|---|
| `accent` | Fill of a selected switch, checkbox, badge, unread dot or progress bar |
| `onAccent` | Text and icons on `accent` |
| `accentText` | Links and accent-colored text on a page or sheet |
| `accentSoft` | Tinted background |

Built-in accents, from the values the apps use today:

| Accent | Light `accent` | Dark `accent` |
|---|---|---|
| `blue` (default, the mobile look) | `#225be3` | `#2e6fea` |
| `coral` (the Desktop and web look) | `#c83d2e` | `#ff695a` |

`onAccent` is set per accent and per base: white everywhere except dark `coral`, where white has a
contrast of only 2.83:1 and `#202020` reaches 5.76:1. Mobile's earlier dark blue `#3276f2` gave
white text 4.19:1, enough for large text and icons only, so dark blue's `accent` is `#2e6fea`
(4.59:1 with white). Links used `#3276f2`, which is 4.28:1 on the dark sheet surface, so dark
blue's `accentText` is one step lighter, `#3c7cf3`.

`accentText` contrast on the page (`bgBase`) and sheet (`sheetSurface`) surfaces:

| Accent | Light page / sheet | Dark page / sheet |
|---|---|---|
| `blue` | 5.72 / 5.24 | 5.06 / 4.58 |
| `coral` | 5.04 / 4.63 | 7.00 / 6.33 |

`onAccent` on `accent`: blue 5.72 light, 4.59 dark; coral 5.04 light, 5.76 dark.
`theme/accent-contrast.test.ts` checks every preset against 4.5:1.

`accentSoft` is the accent at 12% opacity in light and 20% in dark.

The built-in accents are exported as `blueAccent` and `coralAccent`. An accent is a value of type
`Accent`: the four roles for `light` and for `dark`. A host may pass its own to `setThemeAccent`
if it supplies all eight values and keeps the contrast above.

`accentFromColor(hex)` derives a whole `Accent` from one picked color, for a person's custom
accent. For each base it starts at the picked color and, while a check fails, mixes it 1% at a time
toward black (light) or white (dark), checking the rounded `#rrggbb`:

- `accent` and `onAccent`: the first step where `onAccent`, white or else `#202020`, reaches 4.5:1
  on the fill, and the fill reaches 3:1 on `bgBase`, `sheetSurface` and `sheetGroup`.
- `accentText`: the first step that reaches 4.5:1 on those three surfaces.
- `accentSoft`: the resulting fill at 12% (light) or 20% (dark).

A color that already passes stays exact, and black or white always passes, so every color gets an
accent. The hex, HSV and contrast math lives in `../src/lib/color/color.ts`, shared with the web.

The theme lives in `src/theme/theme.ts`. `colors` is one live object: `setThemeBase` and
`setThemeAccent` rewrite it in place and notify subscribers. `getTheme().revision` counts changes,
for caches that only compare with the last theme. Styles made with `themedStyleSheet`
rebuild when the base or accent changes, and a component re-renders on a change by calling
`useTheme()`. Saving the person's choice is the app's job.

Primary buttons do not follow the accent. In every accent they are `textPrimary` with a `bgBase`
label, near-black in light and near-white in dark, including the floating create (+) button and
buttons an app draws itself. The accent marks links, selection, focus, progress and unread items.

Accent does not change meaning colors. Success, warning, danger, merge and diff colors belong to
the base, so a red accent never makes an ordinary button look destructive: a destructive action
also says what it does and asks for confirmation.

### Roles

| Group | Roles |
|---|---|
| Surfaces | `bgBase`, `bgPanel`, `bgRaised`, `sheetSurface`, `sheetGroup`, `translucentFill` |
| Text | `textPrimary`, `textSecondary`, `textMuted` |
| Lines | `borderSubtle`, `inputBorder` |
| Accent | `accent`, `onAccent`, `accentText`, `accentSoft` |
| Status | `statusGreen`, `statusAmber`, `statusRed`, `onStatusRed`, `statusPurple`, `statusBlue` |
| Merge | `mergeGreen`, `onMergeGreen` |

`statusBlue` is an informational color, such as a note callout or a renamed file. It belongs to the
base and does not follow the accent.

Chat, composer, diff, syntax and terminal colors are extra groups in the same palette, used only by
the components that draw them.

## Shape, space and type

These are the values in `src/theme/theme.ts` and are the same in every theme.

- Space: 4, 8, 12, 16, 24.
- Radius: `control` 12 for what you tap; `surface` 16 for what holds content; `floating` 24 for the
  composer and dialogs; `tile` 10; `mark` 4; `pill` for round shapes. A shape inside another uses
  the parent radius minus the gap.
- Type: title 18, control label 15, body 14, meta 12. Text follows the system text size and may
  wrap or grow its row; it is not cut to keep a height.

## Behavior every component keeps

- **Touch**: at least 44 by 44 pt on iOS and 48 by 48 dp on Android, through `hitSlop` when the
  drawing is smaller.
- **Press and disabled**: opacity 0.7 pressed, 0.4 disabled. No hover-only information or actions.
- **Contrast**: 4.5:1 for text, 3:1 for large text, icons and field borders.
- **Screen readers**: role, label and state on every control. A change with no focus is announced.
- **Color is never the only signal**: pair it with text, an icon or a shape.
- **Motion**: follows the system reduced-motion setting.
- **Haptics**: light selection feedback when a choice changes, not on every tap.
- **Keyboard and safe area**: sheets, fields and bottom bars stay above the keyboard and clear of
  system areas.
- **Gestures**: a swipe or long press always has a visible or accessible alternative.

Both platforms use the same components and look. They differ where the system owns the behavior:
the Android back button closes the top sheet, and permission prompts, share sheets and the
keyboard stay native.

## Components

Every component takes its visible and spoken text as props.

| Component | Module | Notes |
|---|---|---|
| `Button` | `Button` | See below. |
| `IconButton` | `IconButton` | A 12 pt icon on a solid 24 pt disc, such as a field's clear button. The target is 36 pt, 52 pt with its hit slop. `label` is required. |
| `Switch` | `Switch` | The track fills with `accent` when on. |
| `SegmentedControl` | `SegmentedControl` | |
| `TextField`, `SearchField` | `text-field/` | `SearchField` needs `clearLabel`. |
| `ListGroup`, `ListRow`, `SectionHeader` | `list/ListGroup` | |
| `Sheet` | `sheet/` | Drag, keyboard and Back behavior. The app connects it once with `setSheetHost` (below). |
| `ActionSheet`, `ConfirmDialog`, `TextPrompt`, `Picker` | one module each | Built on `Sheet`. |
| `StateView` | `StateView` | Loading, empty, error and offline. The app keeps its worded presets. |
| `Toast` | `Toast` | `useToast` holds the message for three seconds. |
| `Spinner`, `StatusDot`, `Disclosure` | one module each | `StatusDot` takes a tone: `success`, `warning`, `danger` or `muted`. |
| `ColorPicker`, `ColorSwatch` | `ColorPicker` | See below. |

`Button` has three sizes, each matching the controls it replaced:

| Size | Geometry | Label | Used for |
|---|---|---|---|
| `large` (default) | at least 48 pt tall | 15 pt | A sheet's full-width action |
| `medium` | 10 pt vertical padding | 14 pt | A dialog's buttons |
| `small` | at least 32 pt tall, 8 pt hit slop | 13 pt | An action on a page, such as Retry |

Variants: `primary` (`textPrimary` fill), `secondary` (`sheetGroup` fill, `textSecondary` label),
`ghost` (no fill, `textSecondary` label), `outlined` (`bgRaised` fill with a hairline border),
`danger` (`statusRed` with `onStatusRed`) and `merge` (`mergeGreen`, for the one action that
lands a pull request). While `busy`, a spinner takes the label's place in a box of the same size,
and the accessibility label stays.

`ColorPicker` is a saturation/brightness area with a 28 pt handle, a hue slider and a swatch with a
`#RRGGBB` field. A touch picks at once and the drag continues past the edges; it never moves,
scrolls or dismisses a surrounding sheet. The handle, swatch and field follow the finger, and
`onChange` runs once when the drag ends, an adjust action runs or a full hex is typed. Hue survives
grays, black and white. The area and slider are adjustable for screen readers: brightness and hue
step by 10. `ColorSwatch` is the round sample, or a rainbow for "any color" when `color` is null.

`PickerListDrawer` stays in the app: its header, close timing and long lists differ from `Picker`,
so the two were not merged. `SwipeActions` and `ReorderList` (from `SwipeRowActions` and
`DragReorderList`) have not moved yet; they must offer an accessible alternative when they do.

### Sheet host

A sheet needs four things only the app knows. The app passes them to `setSheetHost` from
`sheet/sheet-host.ts` before the first sheet renders:

- `useBackClaim`: system Back, which closes the top sheet.
- `subscribeKeyboard` and `currentKeyboardHeight`: where the keyboard is.
- `useWindowInsets` and `useWideLayout`: the window's safe area and whether to center the sheet.
- `useDismissLabel`: the spoken name of the grabber.

`apps/mobile` does this in `src/layout/noop-ui-sheet-host.ts`, imported first by `app/_layout.tsx`.

Markdown, code, transcript and composer pieces come after these, because they depend on them.
