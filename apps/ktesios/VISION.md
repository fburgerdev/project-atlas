# Ktesios

## What I want from it

I want an actively maintained collection of useful files. If I open the folder on the server without Atlas, I should be able to understand the names, find a customer or project and open the files with ordinary tools.

Consider files coming through Hestia and Hermes, including uploads, finished work and attachments. Use their context to decide what is worth keeping, what to call it and where to put it. A signed contract is a good candidate. A screenshot I supplied to explain a problem might only be useful for the duration of that conversation. I can give specific filing instructions through Hestia.

Mnemo keeps its Markdown. Daedalus keeps its own examples and instructions. They can retain their own copies even when the active collection no longer needs a file.

## One authoritative folder

For example, the Hub holds the whole active collection. Google Drive receives selected important documents and things I want to print. SharePoint receives a safety copy of the Hub. I can configure these destinations independently. Private copies flow outwards. Edits to these one-way copies never flow back to the original. A later update can overwrite those edits.

Multiple destinations give me redundancy. I want a separate destination for an archive if I decide to keep material that has outlived its purpose in the active folder.

## Keeping the collection current

Ktesios identifies outdated files. Hestia can present them the next time I run an update, with the reason and proposed destination for each. Wait for my answer. There is no countdown. If I leave the question open, the files stay where they are.

If I choose to keep a file, leave it in place. If I approve removal and there is no archive configured, move it to recoverable trash. If an archive is configured, keep the active file until archiving succeeds, even if the destination is offline for a long time.

## Sharing

I can ask Hestia to send a particular revision as an attachment, create a download link, grant ongoing folder access or share an editable document. I approve anything that reaches another person, including a colleague. [Agora](../agora/VISION.md) applies the same inherited permissions and exceptions to folders and files as it does to knowledge in Mnemo.

Automatically consider files generated in an employee’s [Hestia workspace](../../docs/architecture/employee-hestia.md#what-the-agent-can-reach) for filing. Preserve the audience through catalogue entries, search and copies. Considering a file gives no permission to share it.

For collaboration, create a separate editable copy. If a colleague edits a proposal in Google Drive, those edits stay there until I ask Hestia to bring them back. Keep the shared copy out of routine one-way updates so my colleague’s changes survive.

## When I open Ktesios

I want a simple file explorer where I can look around and check settings. Routine organization should happen automatically. I can make changes and configure storage by talking to Hestia.

See [keeping useful files](../../docs/architecture/interactions.md#keeping-useful-files) for current behavior, gaps and verification.
