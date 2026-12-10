# Work the design rules imply

The design rules in `CLAUDE.md` were rewritten as intent, and the app falls short of several. This lists the work that closes the gap, and what was decided against. An entry leaves this file when a test or the code carries it, and the file is deleted when the work lands.

## How an entry is worked

One entry at a time. The session agent describes what is planned for the entry and the repo owner signs it off before anything is built. When it lands, the remaining entries are updated with whatever the work changed.

## Entries

| Work | Rule | Notes |
|---|---|---|
| Show every change in history as a standard difference, old beside new, the same for a person's change and an agent's | 14 | Needs a difference display for every field kind, for structure changes and for interface changes. Choice fields cannot show old beside new today. |
| Remove showing a change in the block it was made in, as its author saw it | 14 | Built and held by tests today. To be removed on purpose. |
| Show one agent call as one reviewable step in history | 14 | History already names an agent's step after its person. |
| Let users define new kinds by combining system kinds | 5 | For example an address made of several basic fields. |
| Decide which basic kinds the system makes visible | 5 | Guided by what stored data is made of: text, numbers, dates, choices, references, groups of named values. |
| Rework recurrence as a combination of basic kinds | 5 | Today the schedule behaviour is one kind the system defines whole. |
| Reuse a block within a document by reference | 4 | Duplicating or placing a block inside a document makes a separate copy today. |
| Copy a block into a document once when it is brought in from elsewhere | 1, 4 | One copy per document, references within it. |
| Store a block's code and its configuration separately | 6 | Today what is saved amounts to a block's settings. |
| Generate a block's settings view from the settings its code declares | 6 | Gives custom blocks a settings panel, and setting changes a standard difference. |
| Keep system blocks tied to the system, with code readable in place | 6 | Making one editable copies it into the document and stops its updates, after a warning the user accepts or cancels. |
| Store a custom block's code as the user wrote it | 6 | Script with its imports and styles, nothing unpacked or flattened. |
| Run every block sealed off, the system's own included | 7 | Speed has not been measured. |
| Keep the components beneath blocks stable | 6, 7 | Blocks import system components, such as the widget for each kind of data. Custom and detached code must keep working as those change. |
| Move every remaining direct read of record storage onto the channel | 8 | One view file is guarded by a test today; several components read storage directly. |
| Stop a file being carried inside a document as encoded text | 2 | A coded block's markup can carry a picture inside it today, and a test allows that. Protections: the sealed frame refuses to show encoded pictures and media; saving refuses encoded-file addresses and long unbroken encoded runs; size limits on a value, an interface's code and a document. None is complete alone. |
| Show on anything that depends on a conflict that it does, with a pointer to the conflict | 12 | Totals, filters and anything else derived from data must know when an input is in conflict. Known gaps where a winner is picked today are recorded as todo tests. |
| Show the side effects of any change before it is made, not only of a removal | 10 | Today removals count what they take. Changes that would invalidate content or create conflicts, such as adding a limit or making a field unique, need the same. |
| A personal or shared switch on an interface | 1, 14, 15 | A personal interface is stored in the document like any other and listed only for its owner. It is not secret: other users can still find and open it. A user who may only read cannot make one. |
| Review the whole app against accessibility practice | none | Followed as general good practice; needs a fuller check than one rule could hold. |
| Bulk editing for users in the interface | idea | A coded block is a user's bulk tool today. |
| Lighter wiring when adding a custom block | idea | For example reading the names a script uses and asking the user to confirm them. |

## Decided against

| Idea | Why |
|---|---|
| File uploads to account storage | Storage cost is low. It makes the app a file-sharing service, with the store review and illegal-content exposure that brings. |
| A rule that a person can do by hand whatever an agent can | Its intent, that a person can see what an agent did, is carried by rule 14. Agent-only abilities are allowed. |
| Showing a reader only the running interfaces | Nothing in a document is secret from a user who may read it. |
