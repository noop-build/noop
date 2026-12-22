import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MessageResponse } from './components/ai-elements/message'

test('message text that looks like HTML/JSX is shown literally, not parsed as markup', () => {
  const html = renderToStaticMarkup(
    createElement(MessageResponse, { isAnimating: false, parseIncompleteMarkdown: false },
      'Diff wraps DialogPrimitive.Close Button in <Tooltip><TooltipTrigger asChild>x</TooltipTrigger><TooltipContent>Close</TooltipContent></Tooltip>')
  )
  assert.match(html, /&lt;Tooltip&gt;&lt;TooltipTrigger asChild&gt;x&lt;\/TooltipTrigger&gt;&lt;TooltipContent&gt;Close&lt;\/TooltipContent&gt;&lt;\/Tooltip&gt;/)
  assert.doesNotMatch(html, /<tooltip/i)
})
