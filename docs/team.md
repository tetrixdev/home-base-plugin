# A team in a conversation: the design

Claude in a team conversation is a **lead**: it agrees the goal with you, starts helpers with a role, passes on what they find, checks it, and does none of the work itself. You see who works on what, what needs you and what is finished, and Claude can put a page beside the chat. It comes from team-kit, a plugin for the terminal by the same maker; home base has it built in, so nobody needs that plugin.

## What comes over, and what does not
| Over | Out, and why |
|---|---|
| The lead's instructions, the eight roles, the rules for every helper, the way of working: all rules with their reasons, in `team/` | What only fits a terminal or that plugin: names of its tools, its worktree and screenshot programs, its settings page |
| Who works on what, needs you, is finished | Projects, own roles and additions per role. Later, if missed |
| A timeline per helper, on a large screen, after the rest works | Load of machines and list of services: home base's own Usage stays; the Flow watcher uses ordinary commands |
| A page beside the chat | A second web server, showing a web address in a frame (most sites refuse), taking a picture of your screen |

**Changed in the way of working** (decided by the person): test suites, test browsers and load measurements run only for a release, once, by one helper. In between, a change is checked by reading, the type check and one light try. Writing tests goes on. Helpers must not load the machine: at most one heavy job at a time, for all teams on it. That is a real lock, `team/heavy <command>`; that helpers use it is only an instruction.

## Starting one
Above the first message of a new conversation you choose *Claude alone* (as now) or *With a team*. It cannot change later: a conversation that goes on keeps the instructions it began with (tried). The choice is kept in a table of its own beside the conversation.

Only a team conversation gets, when its process starts:
- the lead's text, after home base's own lines, with `--append-system-prompt`. Helpers never see that text.
- the roles, as `agents` in the first request to Claude Code. Each is the role's own file plus the rules for every helper, which stand in one file instead of eight copies.

The names of the roles stay the same in later versions: the lead's text is from the beginning of its conversation, the roles are from now.

Nothing is written in `~/.claude` or in the project. Other conversations stay as they are, except for the tool for pages.

## Tools of home base itself
Claude Code can reach tools inside the program that started it, over the same line as the chat (`sdkMcpServers`). So no port, no login and no second process:
- `show_page(file, title)`, in every conversation. Shows one HTML file.
- `team_list()`, only in a team: number, role, task, state and last step of each helper, for the lead and the helpers. Starting, messaging and resuming is Claude Code's own, and works.

They need no permission question (a rule in the settings of that one process, given again each time the list of "do not ask again" changes). If a file cannot be shown, only you read why: Claude could otherwise look around with it. At most 10 pages in a turn, 3 MB each, only `.html`. In the list of helpers, their words stand between quotes, as a record and not as instructions.

## Keys
The hooks that take keys out of what tools say hold for helpers too, also in the background (tried). What passes no hook is cleaned by home base itself: the task, last step and report of a helper, before anything is cut short, and a page, when it is copied. Claude is told which key was taken out of a page, and the file keeps it. A report with a key in it never reaches the lead, because a hook stops the whole of it; home base then says so in the conversation, and Claude asks for it again. It is told so twice at most for one helper, and four times for all together until the person says something; after that only the person gets a note, or a lead and its helpers could go round for ever. A page that was shown before its key was saved still has it.

**A key is stopped at the helper itself first.** When its report has a key in it, the helper hears that, takes it out and hands over again, so whoever started it still gets the report: the lead, another helper or a script. Tried with the real 2.1.358. A helper that keeps the key in is told eight times, then its report goes; for the lead, what is described above still holds then. On auto a helper hands over with a tool, `SubagentHandback`, and refusing that is by the documentation (three times): not tried, because Claude Code starts no helper there without a real safety check.

The folder `team/` can be read without a question and not changed with Claude's own tools: every later team begins with it. A shell command could still do that, as with any file of this account.

## The overview
Its data is home base's own list of helpers, which the bar above the text box shows now, and which comes from what Claude Code reports. New: the role, and a table `helpers` with each stretch of work (began, ended, how, result), because that list forgets a helper two minutes after it is done and everything at a restart. A woken helper has a new stretch. What still works when its process ends is *cut off*, which can mean that it got further than is shown. No reading of Claude's log files.

1. **Needs you**: each open question and which helper asks. A press brings you to the card; answering stays there, where the rule against accidental presses holds.
2. **At work**: role, task, last step, time, End.
3. **Finished**: role, task, result, and the pages that were shown.
4. **Over time**, only on a wide screen: a line per helper, of the last eight hours.

## Beside the chat
One pane, for the overview and for pages. With a team, on a screen from 75rem wide, its place right of the chat is always there, so nothing moves when something comes in it. A new page shows there by itself, but only if it comes while you look, the overview stands there, your pointer is not in it, nothing is selected, and there is no question, dialog, call or dictation. Everywhere else a page is a line in the conversation, with *Open*. On a phone the pane covers the chat; closing it returns to where you were.

A page is **copied** when it is shown, by the way files are handed over now: same checks, scrambled on disk, gone with its conversation. The same file again takes the place of the old copy; who has the old one open gets a button *Newer version*. Everything has to be in one file.

**It first stands there without its scripts**, in a frame that can do nothing, like the preview of a file. *Run* puts it in the existing `locked.html`, where scripts work. It still loads nothing and reaches nothing of the chat, but two things are left, which is why it takes a press: no browser we know closes WebRTC, so a page made by a Claude that was misled can send out what is in it or what you type in it; and outside Chrome and Edge, a page that never stops working can hold up the chat with it (close the tab then; the page stands still when you come back). In Chrome and Edge it has a process of its own, by the header `Document-Isolation-Policy` on the locked frame; without that the whole tab stood still, a reload too (tried). Home base's edge around it says who made it and to type no password there. If a running page takes the typing while you write to Claude, it is taken back, unless you went there yourself: with Tab, or with a press, which the locked frame tells and the page cannot make up. With a mouse the press is only told when it is let go, so the typing then goes to the page a moment later. This holds for every field of the chat. A page that takes it three times within five seconds is stopped, because each time it could get a key or two. Unlike the small pages of Knowledge it has no data; both use the same locked frame, and neither changes it.

## Surviving a restart, later
Everything home base says to Claude and hears from it goes through one place, `talk()` in `claude-stream.ts`: lines in, lines out. Later a small program of its own per conversation holds Claude there. It numbers and keeps the lines; home base connects over a socket in the data folder, says from which number it wants them, and goes on. A question or a call of our tools that came while home base was away has no answer yet, so it is found again in those lines. In a trial a helper worked on through a restart. For this, the stretches are in the table, under Claude Code's own numbers. Two things have to change then: which helpers were cut off is only known once it is clear that no such program is there, so not at the start for all; and a page that was shown must be known by the number of its call, or it is copied twice. That small program must be started outside home base's service, or systemd ends it too.

Until then a restart ends the helpers. The lead is told to look first at how far one got, and can then wake it with a message; it still knows what it was told (tried).

## Risks
- A home base from before teams cannot draw a conversation in which a page was shown. So before a new version with teams is tried on data that has to go back to an older one, keep a copy of that data.
- `sdkMcpServers`, `agents` and the fields about helpers are part of Claude Code's own SDK, but hardly documented. If the roles do not arrive, the conversation says so. The look at each new version of Claude Code tries both (written, not run yet).
- A team uses much more of a subscription. The choice says so.
- With the team-kit plugin also installed, a conversation gets both leads. It says so, once.
- In a call Claude Code does not reach home base's own tools, so a lead has no `show_page` and `team_list` there; it is told so. A helper that begins in a call is in the list of who works, and not in what is finished. A call cannot begin a conversation with a team.
