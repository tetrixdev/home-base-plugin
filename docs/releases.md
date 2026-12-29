# Which versions root takes: open
*Parked. Nothing of this is built, and `sudo hbc update` without a name refuses. The person decides when it is taken up again.*

On a server with containers, root would update itself and everyone's home base from the repo. Whoever can write to the repo, Claude included, must not be able to bring something onto such a server that way. A login to GitHub proves nothing: Claude uses the same one. So a person has to approve a version, in a way that a server can check.

## Three ways
| | What signs | Good | Bad |
|---|---|---|---|
| 1 | A release key that root keeps on the maker's server, used after an approval with a passkey | Says nothing in public. A new address changes nothing. | Whoever is root there can sign for every server without the person. |
| 2 | The passkey itself, in the approval window of the maker's server | Nobody can sign without the person. | The name of that server is in every signature, and when it changes nothing can be signed any more. |
| **3** | **The passkey itself, on a small neutral page only for releases** | Nobody can sign without the person, and no server of anyone is named. | One more page to keep, and it must not be Claude who can change it. |

**The advice is 3.** Two passkeys on two devices there too.

## What any way needs
- **Signed is one fixed text**, so that a signature for something else never counts: first the line `home base release 1`, then the version's number, the date, the commit, and one hash of all files.
- **That hash is of the files as git keeps them**: for each path its mode and SHA-256, in a fixed order. Not of a `git archive`, whose bytes can differ from one git to another. SHA-1, which git's own commits use, is not enough.
- **Only a higher number is taken**, or an old version with a known hole could come back; and not a huge jump, or one wrong signature would shut out all later ones.
- **Fetching and hashing goes without administrator rights.** Root only gets files that were found good. The address of the repo is fixed in a file of root, not read from the owner's folder.
- **`sudo hbc trust KEY` is dangerous**: who gets an administrator to type it decides everything from then on. It has to say so, show the old and new key, and never be something that Claude's message asks for.
- **`./home-base update` needs the same check.** Now it takes what the repo has.
- **The person sees** the number, the commit, how many files changed and which. A description by Claude is marked as such.

## What a signature does not cover
That the version has no faults; the packages from npm and Ubuntu that it fetches, beyond the hashes in the lock file; the first install, which trusts what was downloaded; and a maker whose devices were taken over.

## The public repository
Every version there is one new commit on top of what is public, with exactly the files of the release. Never made anew, never a force push: `update` then finds commits that the newest version does not have, and refuses for good for everyone who installed before. Tried in a blind install.
