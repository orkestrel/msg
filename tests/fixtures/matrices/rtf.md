# RTF

What state the `extractRTFHTML` lexer moves to, and what text it adds to the extracted HTML, for each byte event in each lexer state at each group depth.

## Reading

- A row is one rule. Its condition columns are checks on a subject, a blank cell is no check, and the row matches when every check is met.
- A check is `x`, `not x`, `a | b`, `none a | b`, `> 5`, `< 5`, `>= 5`, `<= 5`, `5..10`, or `outside 5..10`. Inside a table, write the bar as `\|`.
- Its outcome columns are what it concludes, one value a cell. Every row that matches speaks, and no two say different things of one subject.
- A state of `holds` is true of the library today and is verified by `collectRTFCases`, which feeds each cell's prefix, event byte, and continuations to the real `extractRTFHTML`.

## Axes

| column | part      | from                                                                                                                                    |
| ------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| from   | condition | `RTF_LEXER_STATES`: `text`, `escape`, `word`, `parameter`, `hex`, `nibble`, `end`, `refused`                                            |
| event  | condition | `RTF_LEXER_EVENTS`: `letter`, `hexLetter`, `digit`, `minus`, `space`, `newline`, `backslash`, `open`, `close`, `quote`, `star`, `other` |
| depth  | condition | `RTF_LEXER_DEPTHS`: open groups before the event, `zero`, `outer` (1), `inner` (2 to `RTF_MAX_DEPTH` - 1), `full` (`RTF_MAX_DEPTH`)     |
| to     | outcome   | the lexer state after the event, from `RTF_LEXER_STATES`                                                                                |
| output | outcome   | `RTF_LEXER_OUTPUTS`: the text the event adds, `nothing`, `byte`, `decoded`, `break`, `ignorable`, or `refused`                          |

## Text

How a byte outside a control word reads.

| id    | from | event                                                                    | depth | to     | output  | why                                                   | state | today |
| ----- | ---- | ------------------------------------------------------------------------ | ----- | ------ | ------- | ----------------------------------------------------- | ----- | ----- |
| rtf-1 | text | letter \| hexLetter \| digit \| minus \| space \| quote \| star \| other |       | text   | byte    | A plain byte is text and adds itself.                 | holds |       |
| rtf-2 | text | newline                                                                  |       | text   | nothing | A raw line end is formatting, not text.               | holds |       |
| rtf-3 | text | backslash                                                                |       | escape | nothing | A backslash opens a control word or a control symbol. | holds |       |

## Groups

How a brace opens and closes a group at each depth.

| id    | from                      | event | depth                  | to      | output  | why                                                                         | state | today |
| ----- | ------------------------- | ----- | ---------------------- | ------- | ------- | --------------------------------------------------------------------------- | ----- | ----- |
| rtf-4 | text \| word \| parameter | open  | zero \| outer \| inner | text    | nothing | A brace below the depth cap opens a group and saves the destination state.  | holds |       |
| rtf-5 | text \| word \| parameter | open  | full                   | refused | refused | A brace at the depth cap refuses the document.                              | holds |       |
| rtf-6 | text \| word \| parameter | close | inner \| full          | text    | nothing | A closing brace inside a nested group restores the saved destination state. | holds |       |
| rtf-7 | text \| word \| parameter | close | outer                  | end     | nothing | The closing brace of the outermost group ends the document.                 | holds |       |
| rtf-8 | text \| word \| parameter | close | zero                   | refused | refused | A closing brace with no group open refuses the document as unbalanced.      | holds |       |

## Escapes

How the byte after a backslash reads.

| id     | from   | event                            | depth | to   | output    | why                                                                                | state | today |
| ------ | ------ | -------------------------------- | ----- | ---- | --------- | ---------------------------------------------------------------------------------- | ----- | ----- |
| rtf-9  | escape | letter \| hexLetter              |       | word | nothing   | A letter after a backslash starts a control word.                                  | holds |       |
| rtf-10 | escape | quote                            |       | hex  | nothing   | A quote after a backslash starts a hex byte.                                       | holds |       |
| rtf-11 | escape | backslash \| open \| close       |       | text | byte      | An escaped backslash or brace is a literal character.                              | holds |       |
| rtf-12 | escape | star                             |       | text | ignorable | An escaped star marks the group an ignorable destination unless `htmltag` follows. | holds |       |
| rtf-13 | escape | newline                          |       | text | break     | A backslash before a line end reads as `par` and adds CR LF.                       | holds |       |
| rtf-14 | escape | digit \| minus \| space \| other |       | text | nothing   | Any other control symbol adds no text.                                             | holds |       |

## Control words

How the bytes of a control word and its parameter read, and how the delimiter after them reads.

| id     | from              | event                                                  | depth | to        | output  | why                                                                      | state | today |
| ------ | ----------------- | ------------------------------------------------------ | ----- | --------- | ------- | ------------------------------------------------------------------------ | ----- | ----- |
| rtf-15 | word              | letter \| hexLetter                                    |       | word      | nothing | A letter extends the control word's name.                                | holds |       |
| rtf-16 | word              | digit \| minus                                         |       | parameter | nothing | A digit or a minus starts the control word's parameter.                  | holds |       |
| rtf-17 | word \| parameter | space \| newline                                       |       | text      | nothing | A space or a line end delimits the control word and is consumed with it. | holds |       |
| rtf-18 | word \| parameter | backslash                                              |       | escape    | nothing | A backslash delimits the control word and opens the next one.            | holds |       |
| rtf-19 | word              | quote \| star \| other                                 |       | text      | byte    | Any other byte delimits the control word and reads as text.              | holds |       |
| rtf-20 | parameter         | digit                                                  |       | parameter | nothing | A digit extends the parameter.                                           | holds |       |
| rtf-21 | parameter         | letter \| hexLetter \| minus \| quote \| star \| other |       | text      | byte    | Any other byte delimits the control word and reads as text.              | holds |       |

## Hex bytes

How the two digits after `\'` read.

| id     | from   | event                   | depth | to      | output  | why                                                                   | state | today |
| ------ | ------ | ----------------------- | ----- | ------- | ------- | --------------------------------------------------------------------- | ----- | ----- |
| rtf-22 | hex    | digit \| hexLetter      |       | nibble  | nothing | A hex digit supplies the byte's high nibble.                          | holds |       |
| rtf-23 | hex    | none digit \| hexLetter |       | refused | refused | A byte that is not a hex digit refuses the document.                  | holds |       |
| rtf-24 | nibble | digit \| hexLetter      |       | text    | decoded | A second hex digit completes the byte, which decodes in the codepage. | holds |       |
| rtf-25 | nibble | none digit \| hexLetter |       | refused | refused | A byte that is not a hex digit refuses the document.                  | holds |       |

## Terminal states

How a byte reads after the document ends or refuses.

| id     | from    | event | depth | to      | output  | why                                                 | state | today |
| ------ | ------- | ----- | ----- | ------- | ------- | --------------------------------------------------- | ----- | ----- |
| rtf-26 | end     |       |       | end     | nothing | A byte after the outermost group closes is ignored. | holds |       |
| rtf-27 | refused |       |       | refused | refused | A refused document stays refused.                   | holds |       |
