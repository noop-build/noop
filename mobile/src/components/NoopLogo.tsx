import { Image } from 'react-native'

const mark = require('../../assets/noop-mark.png') as number

type Props = {
  size?: number
}

export function NoopLogo({ size = 24 }: Props) {
  return (
    <Image
      source={mark}
      accessibilityIgnoresInvertColors
      style={{ width: size, height: size }}
    />
  )
}
