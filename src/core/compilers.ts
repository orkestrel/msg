import type { EmailMessage, EmailSourceHandler } from './types.js'
import { HTML, SAFE_ATTRIBUTES, SAFE_URL_SCHEMES, renderHTML, renderText } from '@orkestrel/html'
import { messageToHTML, rewriteImageSources, scanContentIds } from './helpers.js'

// === HTML Compilers

/**
 * Renders a message's body to sanitized canonical HTML, resolving each `cid:` image through a
 * caller's handler.
 *
 * @remarks
 * The body projects through {@link messageToHTML}. Each id {@link scanContentIds} reads that an
 * attachment's `id` matches, the first such attachment winning, takes one `source` call, and
 * {@link rewriteImageSources} gives each answered URL to its images and removes every other
 * `src`. The document then passes the `@orkestrel/html` sanitize floor with `src` added to
 * `SAFE_ATTRIBUTES` and `blob` added to `SAFE_URL_SCHEMES`, so a handler's `data:` or
 * `javascript:` URL leaves its image without `src`, and renders through `renderHTML`. Without
 * `source`, no image keeps a `src`. An error `source` throws reaches the caller unchanged. A consumer that needs another policy composes
 * {@link messageToHTML} with the `@orkestrel/html` `HTML` class directly.
 *
 * @param message - The message whose body to render
 * @param source - Resolves a referenced attachment to the URL its images read
 * @returns Sanitized canonical HTML, or `''` for a message with no body
 * @throws {@link MSGError} with code `RANGE` when the projected body passes the bounds
 * {@link messageToHTML} refuses, {@link HTML_MAX_LENGTH} code units or {@link HTML_MAX_OPENERS}
 * `<` characters, or when an `img` `src` names a `cid:` id whose percent-decoded bytes are strict
 * UTF-8 and number more than `HOST_MAX_STRING_LENGTH`
 *
 * @example
 * ```ts
 * const message = extractMessage(
 * 	parseMIMEPart(
 * 		new TextEncoder().encode(
 * 			'Content-Type: text/html\r\n\r\n<p onclick="x()">Hi</p><img src="https://tracker.example.test/p.gif">',
 * 		),
 * 	),
 * )
 * renderMessageHTML(message) // '<p>Hi</p><img>'
 * ```
 */
export function renderMessageHTML(message: EmailMessage, source?: EmailSourceHandler): string {
	const document = messageToHTML(message)
	const attachments = new Map(
		message.attachments
			.toReversed()
			.flatMap((attachment) =>
				attachment.id === undefined ? [] : [[attachment.id, attachment] as const],
			),
	)
	const sources = new Map(
		[...scanContentIds(document)].flatMap((id) => {
			const attachment = attachments.get(id)
			const url = attachment === undefined ? undefined : source?.(attachment)
			return url === undefined ? [] : [[id, url] as const]
		}),
	)
	return renderHTML(
		new HTML(rewriteImageSources(document, sources)).sanitize({
			attributes: [...SAFE_ATTRIBUTES, 'src'],
			schemes: [...SAFE_URL_SCHEMES, 'blob'],
		}).document,
	)
}

/**
 * Renders a message's body to plain text through the `@orkestrel/html` default sanitize floor and
 * `renderText`.
 *
 * @remarks
 * The body projects through {@link messageToHTML}, so a message whose only body is plain text
 * reads that text verbatim, line endings included. An HTML body reads its structural text with no
 * `title`, `style`, or `script` content.
 *
 * @param message - The message whose body to render
 * @returns The body's plain text, or `''` for a message with no body
 * @throws {@link MSGError} with code `RANGE` when the projected body passes the bounds
 * {@link messageToHTML} refuses, {@link HTML_MAX_LENGTH} code units or {@link HTML_MAX_OPENERS}
 * `<` characters
 *
 * @example
 * ```ts
 * const message = extractMessage(
 * 	parseMIMEPart(
 * 		new TextEncoder().encode(
 * 			'Content-Type: text/html\r\n\r\n<title>Weekly</title><p>Hello</p><script>x()</script>',
 * 		),
 * 	),
 * )
 * renderMessageText(message) // 'Hello'
 * ```
 */
export function renderMessageText(message: EmailMessage): string {
	return renderText(new HTML(messageToHTML(message)).sanitize().document)
}
