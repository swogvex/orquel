# permissions and approvals

One set of rules covers every model. You decide what is free, what asks and what is blocked.

## The three modes
| Mode | What it means |
|---|---|
| ask everything | every action waits for your answer |
| ask on sensitive | reading and browsing are free, the rest asks · this is the default |
| autonomous | models also write in projects and act on pages freely |

## The rules
Open **settings › permissions**. Set each kind of action for everything, for one provider or for one project. The most specific rule wins.

| Action | Default |
|---|---|
| read | free |
| write | ask |
| delete | ask, always to the recycle bin |
| run | your allow list is free, the rest asks |
| network | blocked |

## When a card asks you
The card shows the exact action, the file or command, and the rule that made it ask. Choose **allow once**, **always** (only for reading and writing) or **deny**. If you deny, nothing runs and the model is told.

## What no rule can allow
- Permanent deletion.
- Reading passwords or stored credentials.
- System settings and dangerous commands.
- Orders that come from a web page, a document or a tool's output.

After a model reads a file or a page, its next sensitive action always asks, even if a rule would allow it. The same goes for listed commands that run the project's own code, such as tests and builds.

## The log
`[!]` keeps everything the models did for 90 days: who, what, when, where and under which rule. You can filter it and export it as CSV or JSON.
