# Mnemo image · proposed folder map

Open the standalone private Git repo and start in `Core/` for the current picture. Follow a relative link or search a detailed collection for the evidence behind it. The entire path works in a plain checkout. Atlas schedules publication using Mnemo’s renderer. Scheduled and manual brain updates run through Hestia. This proposed map describes the intended layout. See the [interaction map](architecture/interactions.md#keeping-knowledge-useful-beyond-atlas) for current coverage and omissions.

```text
/
├── README.md                   How to read the image and when it was refreshed
├── Core/
│   ├── <published views>       Workflow-specific views with linked Mnemo notes
│   ├── People/                 Mnemo briefings with last contact from Hermes
│   ├── Organizations/          Maintained organisation notes
│   ├── Learnings/              Condensed findings worth retaining
│   ├── Calendar.md             Chronos’s calendar in date order
│   └── …                       Other maintained notes from the brain
├── Contacts/                   Hermes
│   ├── Index.md                Every contact, including those without a Core note
│   └── <contact>/History.md    Dated exchanges with links to the source records
├── Threads/                    Hestia conversations with speakers and dates
├── Work/                       Working documents at their associated nodes
│   └── <node path>             Container nodes are folders, terminal nodes are files
├── Messages/
│   └── <channel>/              For example, Mails/ and WhatsApp/
├── Browsing/                   Odysseus browsing archive
├── Agent/                      Portable instructions, including writing guidance
├── Artifacts/                  Daedalus improvement material by format
│   └── <format>/               Captures, feedback and learning pools
├── Files/                      Original documents, with protected files kept encrypted
└── Archive/
    ├── <published note paths>  Archived notes at their source-relative paths
    └── Work/<node path>        Frozen work with the same hierarchy as live work
```

## How code determines a path

The owning app publishes the labels, parent relationships and whether each node is a container or a terminal record. Mnemo walks the published hierarchy from its highest node. Each container contributes a directory and each terminal node contributes one file. An empty container still renders as a directory. Hestia’s working documents follow their association with those nodes. Archiving preserves the relative path under the archive root.

For GTD, a work path could be `Work/<area>/<project>/<next action>.md`. For Oater, code follows whatever containers Athena publishes and writes the card as the terminal file. The same traversal handles both. Likewise, the channel published for a message determines its directory under `Messages/`. Adding a channel or changing the depth of a workflow requires only the corresponding published structure. No model interprets record text to choose a path.

Core can still include GTD views such as Next Actions or Waiting For when Athena publishes them for that workflow.

## How an agent would use it

- **Before a call**, open the person's Core briefing. For the wording of an agreement, follow its link to the Hermes history and then the dated exchange. For a person without a briefing, start in the contacts index.
- **To resume a project**, open the project note for its state and where work stopped. Follow its thread link for the discussion, or open its Work folder for the document to revise.
- **To find a detail Core has dropped**, search the relevant collection directly. A thread stays available in full when a project note is shortened. A working document has a different purpose and shows the latest version.

## Proposed filing choices

Use familiar subject and collection names at the root. Combine app data where it answers one question on one page. Within detailed collections, keep each source record once and link to it from the other views. For example, a contact history can point to the sent mail while the mail draft and its later feedback remain available for Daedalus’s comparison.

Keep the reading instructions in the root README short. Each app can publish further guidance relevant to an outside agent under Agent/. Use ordinary relative Markdown links throughout so navigation also works outside Atlas.
