# Library problems

Every kind of problem the library has shown, what caused it, and how Shelf now finds and fixes it. The **Library check** (Settings › Library › Library check on the native wall) looks for each kind after every sync. It fixes one only when the owner says yes. Design: `docs/superpowers/specs/2026-10-21-library-check-design.md`.

When a new kind turns up, add it here first, then give the check a way to find it.

---

## 2026-10-21: Springsteen's Greatest Hits on two spines

**What the owner saw:** two *Bruce Springsteen – Greatest Hits* spines. The library had no such album of its own. Nothing on the NAS had changed.

**What was wrong:** three faults in Shelf's own server, together.

1. **A merge rule keyed by title alone.** A merge confirmed on 3 Sept ("greatest hits" → Various Artists) reached every album called *Greatest Hits*: seventeen artists' albums became one of 212 songs.
2. **Copies left behind.** On 30 Sept a fix (017eeab) stopped that rule reaching an artist's own whole album, so Bon Jovi's, INXS's, Dido's and others moved back to their own spines. But sync only ever retired whole albums, never single songs. A few loose songs kept the merged album alive, with every moved song still on it. 447 files across the library sat on two spines (Billboard Hot 100, CCR's Forever, Slipknot and more).
3. **A borrowed cover.** Navidrome gives every *Greatest Hits* with no art of its own the same picture, Springsteen's, most likely found by name. Shelf took it as real art until three artists shared it, so INXS's spine wore it.

Navidrome also split Springsteen's own *Greatest Hits* into six albums of one to four songs. None was a whole album alone, so the rule took them all.

**Fixed in the server (2026-10-21):**
- A rule no longer takes an artist's split album: one artist's pieces that together make a whole album stay theirs.
- A rip missing its first song still counts as whole (Shania Twain's, songs 2–21).

**Now found and fixed by the Library check:**

| Kind | Found when | Fix |
|---|---|---|
| Duplicate copies | a file is present under two live albums | **Remove copies**: deletes the leftover copy, or keeps it missing if a star, playlist, queue place or history points at it |
| A merge that is too broad | a merge rule's album holds one artist's own whole album (not the rule's own artist) | **Undo the merge**: removes the rule, syncs, and moves stars, playlists, queue and history back to the pieces |
| Borrowed cover | a picture from the music index is shared by albums of 2 to 9 different artists | **Find its cover**: looks the album up on its own and replaces the picture only when sure |

The 447 copies were cleared by hand on 2026-10-21, before the check existed.

Known limits of the checks:
- **A merge that is too broad** looks for one performer's whole album inside the merged one. An original cast recording or a classical sampler filed under Various Artists, with four or more numbered tracks by one ensemble, could be flagged as well. Since 2026-11-27, **Leave it** takes such a row off the list (see below). None were on shelf on 2026-10-21.
- **Fix all** fixes what was listed when it was pressed. Copies an undo brings to light wait for the next press.
- **A borrowed cover** whose lookup is not sure stays listed while its album still wears the picture, even once every other album wearing it has its own cover. Nothing tells the real owner from a borrower, so the owner's stays listed too, until a lookup is sure or its cover changes. Leave it takes the owner's row off the list. Since 2026-11-27 more lookups are sure: see "Covers for albums holding some of a release's songs" below.


---

## 2026-10-23: a library read

What the Library check's newer kinds find on shelf, read with the check's own rules (`scripts/library-read.ts`, over a copy of the database). It is the baseline the check is measured against. Earlier that day, 100 multi-disc sets (3,802 files) were retagged on the NAS from the Mac so each set is one album (the owner: "keep the disc fix"). Every problem below was left on purpose: The owner's library is the test bed for the Shelf fixing them on its own side (design: `docs/superpowers/specs/2026-10-23-library-check-overhaul-design.md`).

Live albums: 1286, songs: 20968

#### Wrong song artist: 37

- Antonín Dvořák – Dvořák: Symphonies 7 and 8 (8: [Unknown Artist])
- Billy Joel – Greatest Hits, Volume I: 1973-2000 (1: Billy Joel • F)
- Bob Marley And The Wailers – Legend (14: Bob Marley & The Wailers)
- Bob Marley And The Wailers – Natty Dread (8: Bob Marley & The Wailers)
- Chris Rea – Auberge (4: [Unknown Artist])
- Chris Rea – The Road To Hell (2: [Unknown Artist])
- Chris Rea – Wired to the Moon (2: [Unknown Artist])
- Coldplay – X&Y (1: 04)
- Corinne Bailey Rae – Corinne Bailey Rae (1: 01)
- Death Cab for Cutie – We Laugh Indoors (3: Death Cab For Cutie)
- Earth, Wind & Fire – Electric Universe (6: [Unknown Artist])
- Earth, Wind & Fire – Heritage (17: [Unknown Artist])
- Earth, Wind & Fire – Live In Rio (15: EWF)
- Earth, Wind & Fire – The Best Of Earth, Wind & Fire, Vol. 1 (9: Earth Wind & Fire)
- Earth, Wind & Fire – The Essential Earth, Wind & Fire (11: Earth Wind & Fire)
- Ed Sheeran – Loose Change (1: [Unknown Artist])
- Edgar Froese – Ambient Highway Vol. 1 (11: Edgar W. Froese)
- Edgar Froese – Ambient Highway Vol. 2 (11: Edgar W. Froese)
- Edgar Froese – Ambient Highway Vol. 3 (10: Edgar W. Froese)
- Edgar Froese – Ambient Highway Vol. 4 (10: Edgar W. Froese)
- Gorillaz – Demon Days (1: 13)
- Hans Zimmer & James Newton Howard – Batman Begins (12: Hans Zimmer & James Newton...)
- Jean-Michel Jarre – Zoolook (7: Jean Michel Jarre)
- Led Zeppelin – Early Years (13: Led Zep)
- Michael Bublé – Call Me Irresponsible (6: Michael Buble)
- Mike Oldfield – Crises (6: MIKE OLDFIELD)
- Mike Oldfield – Five Miles Out (5: MIKE OLDFIELD)
- Mike Oldfield – Q.E.2 (8: MIKE OLDFIELD)
- Mike Oldfield – The Killing Fields (17: MIKE OLDFIELD)
- Mike Posner & the Brain Trust – A Matter Of Time (1: Mike Posner & The Brain Trust)
- Motörhead – The Best Of Motorhead (2CD) (46: Motorhead, Mötorhead)
- O.A.R – In Between Now and Then (1: [Unknown Artist])
- Slipknot – 870621345 (15: SlipKnot)
- Stevie Ray Vaughan & Double Trouble – Stevie Ray Vaughan - Unplugged (15: Stevie Ray Vaughan and Double Trouble)
- System Of A Down – Toxicity (1: System of a Down)
- The Goo Goo Dolls – Dizzy up the girl (3: [Unknown Artist])
- blur – The Great Escape (15: Blur)

#### Discs not numbered: 73

- Avicii – Avicii
- Avril Lavigne – Let Go
- Avril Lavigne – Under My Skin
- Bob Marley – Legend
- Bob Marley And The Wailers – The Collection
- Bon Jovi – These Days
- Claude-Michel Schönberg – Miss Saigon
- Coldplay – X&Y
- Creedence Clearwater Revival – Forever
- David Bowie – Diamond Dogs 30th Anniversary Edition
- Earth, Wind & Fire – 1997  -  In the Name of Love
- Earth, Wind & Fire – Last Days And Time (CBS LP)
- Electric Light Orchestra – Flashback
- Ella Fitzgerald – The Cole Porter Songbook
- Elton John – Greatest Hits Elton John
- Eminem – Relapse
- Flogging Molly – Within A Mile Of Home
- Green Day – American Idiot
- Jay-Z – Kingdom Come
- Jay-Z – The Blueprint 2- The Gift and the Curse
- Juelz Santana – What The Game's Been Missing!
- Kate Bush – Cloudbusting
- Kate Bush – The Red Shoes
- Kate Bush – This Woman's Work
- Kylie Minogue – Ultimate Kylie
- Lady GaGa – The Fame Monster
- Led Zeppelin – Celebration Day [2156]
- Led Zeppelin – How the West Was Won [2156]
- Led Zeppelin – Physical Graffiti [2156]
- Manic Street Preachers – Lipstick Traces
- Marilyn Manson – Lest We Forget (The Best Of)
- Massive Attack – Collected
- Michael Bublé – Call Me Irresponsible
- Michael Jackson – Michael Jackson Greatest Hits
- Mike Posner – One Foot Out The Door
- Nirvana – Nirvana - Unplugged
- Oasis – Familiar To Millions
- Paul Simon – Graceland
- Peter Gabriel – Hit
- Phish – A Live One
- Pink – I'm Not Dead
- Pink Floyd – Animals
- Pink Floyd – The Wall
- Pretty Lights – Filling Up The City Skies
- Rammstein – Herzeleid
- Red Hot Chili Peppers – Californication
- Red Hot Chili Peppers – Freaky Styley
- Red Hot Chili Peppers – Stadium Arcadium
- Rod Stewart – The Great American Song Book
- Rod Stewart & The Faces – Changing Faces - The Very Best Of
- Status Quo – Gold
- Status Quo – Picturesque Matchstickable Messages From The Status Quo
- Stevie Ray Vaughan & Double Trouble – SRV Box Set
- Studio 99 – Duets For Lovers
- Sublime – Sublime
- The Clash – Story of the Clash
- The Doors – Best Of The Doors
- The Eagles – Eagles
- The Eagles – Long Road Out Of Eden
- The Jam – Snap
- The Smashing Pumpkins – Mellon Collie and the Infinite Sadness
- U2 – The B-Sides 1980-1990
- U2 – The B-Sides 1990-2000
- Various Artists – 101 Classical Hits
- Various Artists – American Anthems
- Various Artists – Ministry Of Sound The Annual 2008
- Various Artists – Mix of all sorts
- Various Artists – Now 69
- Various Artists – Now 70
- Various Artists – Now 73
- Various Artists – Now That's What I Call Music! 20
- Various Artists – The Best Christmas Album In The World Ever
- Various Artists – The Best Sixties Album In The World... Ever!

#### Songs not numbered: 102

- AC/DC – Back in Black (5 of 5)
- AC/DC – The Very Best (1 of 8)
- Adele – 19 (1 of 23)
- Akon – Freedom (5 of 8)
- Alicia Keys – As I Am (1 of 6)
- Avicii – Avicii (85 of 235)
- Billy Joel – Greatest Hits, Volume I: 1973-2000 (5 of 21)
- Black Eyed Peas – The E.N.D. (The Energy Never Dies) (6 of 6)
- Bob Marley – Exodus (9 of 9)
- Bob Marley – Kaya (4 of 10)
- Bob Marley – Legend (9 of 40)
- Bon Jovi – Have A Nice Day (14 of 14)
- Bruce Springsteen – Born in the U.S.A. (2 of 3)
- Cypress Hill – Till Death Do Us Part (3 of 6)
- Dire Straits – Money For Nothing (1 of 11)
- Dispatch – Bang Bang (1 of 2)
- Ellie Goulding – Full set Live (14 of 14)
- Elton John – Greatest Hits Elton John (1 of 50)
- Europe – Europe (1 of 10)
- Frank Sinatra – The Reprise Collection (1 of 41)
- Free Trade – Plus 30 (10 of 10)
- G-Unit – Beg For Mercy (2 of 17)
- Guns N' Roses – Chinese Democracy (14 of 28)
- Jack Johnson – In Between Dreams (3 of 13)
- Jack Johnson – On And On (1 of 10)
- Jay-Z – Collision Course (2 of 5)
- Jay-Z – The Black Album (6 of 15)
- Jay-Z – The Blueprint 2- The Gift and the Curse (1 of 31)
- Jay-Z – Vol.2...Hard Knock Life (1 of 6)
- Jethro Tull – Aqualung (11 of 11)
- Jethro Tull – Heavy Horses (9 of 9)
- Jethro Tull – In Concert (BBC) (8 of 8)
- Jethro Tull – J-Tull Dot Com (14 of 14)
- Jethro Tull – Living in the Past (19 of 19)
- Jethro Tull – Nightcap (31 of 31)
- Jethro Tull – Roots to Branches (10 of 10)
- Jethro Tull – Stand Up (10 of 10)
- Jethro Tull – Stormwatch (9 of 9)
- Johnny Cash – Unearthed, Vol. 1: Who`s Gonn (12 of 12)
- Kanye West – Collage Dropout (14 of 27)
- Kanye West – The Graduation (1 of 16)
- Katie Melua – Call Off the Search (11 of 12)
- Kooks – Inside In - Inside Out (14 of 14)
- Kraftwerk – Autobahn (6 of 6)
- Kraftwerk – Electric Cafe (6 of 6)
- Kraftwerk – The Man Machine (6 of 6)
- Kraftwerk – Trans-Europe Express (4 of 4)
- Kylie Minogue – Aphrodite (12 of 12)
- Led Zeppelin – Early Years (13 of 13)
- Lighthouse Family – Ocean Drive (9 of 9)
- Linkin Park – Reanimation (15 of 15)
- Lucie Silvas – Breathe in (13 of 13)
- Mashup – The Youtube Mashup Project (2 of 11)
- Matchbox 20 – Yourself Or Someone Like You (7 of 8)
- Metallica – Garage Days Re-Revisited (7 of 11)
- Metallica – Garage Inc. (23 of 23)
- Metallica – Kill 'em All (9 of 10)
- Metallica – Reload (11 of 13)
- Metallica – Ride the Lightning (5 of 8)
- Michael Bublé – Michael Bublé (3 of 10)
- Mike Posner & the Brain Trust – A Matter Of Time (1 of 11)
- Monty Python – Monty Python Sings (25 of 25)
- Nas – Illmatic (2 of 13)
- Nas & Damian Marley – Distant Relatives (2 of 8)
- Neil Diamond – Home Before Dark (2 of 15)
- Nelly – Country Grammar (1 of 15)
- Nirvana – In Utero (1 of 10)
- Nirvana – Nevermind (1 of 9)
- O.A.R – In Between Now and Then (7 of 8)
- Oasis – Definitely Maybe (6 of 9)
- Otis Redding – The Very Best of Otis Redding (15 of 15)
- Phish – A Live One (15 of 60)
- Ray Charles – Standards (2 of 17)
- Reel Big Fish – Turn the Radio Off (9 of 11)
- Robbie Williams – Intensive Care (12 of 12)
- Shania Twain – THE WOMAN IN ME [1995] (5 of 9)
- Sublime – Sublime (17 of 35)
- Susan Enan – Plainsong (1 of 11)
- The Beach Boys – Smiley Smile / Wild Honey (1 of 29)
- The Beach Boys – The Greatest Hits (1 of 18)
- The Beatles – Abbey Road (1 of 18)
- The Beatles – Anthology 1 (13 of 13)
- The Beatles – Anthology 2 (9 of 9)
- The Beatles – Anthology 3 (6 of 6)
- The Beatles – Rubber Soul (3 of 17)
- The Game – The Documentary (1 of 5)
- The Goo Goo Dolls – Dizzy up the girl (2 of 10)
- The John Butler Trio – Zebra (2 of 3)
- The Notorious B.I.G. – Life After Death (2 of 23)
- The Notorious B.I.G. – Ready To Die (1 of 17)
- The Police – Every Breath You Take: The Singles (1 of 13)
- The Waterboys – This Is The Sea (Remastered) (20 of 22)
- Tom Petty – Wildflowers (6 of 22)
- Vampire Weekend – Contra (1 of 11)
- Van Morrison – Moondance (2 of 10)
- Various Artists – Billboard Hot 100 Singles Chart (1 of 99)
- Various Artists – Greatest Hits (1 of 14)
- Various Artists – Mix of all sorts (209 of 268)
- Various Artists – Now 69 (5 of 18)
- Various Artists – Now That's What I Call Music Vol. 74 (34 of 34)
- Various Artists – [Unknown Album] (69 of 76)
- Wyclef Jean – The Carnival (1 of 24)

#### One singer, filed as Various Artists: 3

- Various Artists – Adagio → Various
- Various Artists – Chronicle → Creedence Clearwater Revival
- Various Artists – Moulin Rouge → Various

#### Fix in the files (numbers that cannot be right): 14

- Avicii – crime single (1 songs, numbered to 46)
- Big Sean – Uknowbigsean Vol 2 (6 songs, numbered to 28)
- Elton John – One Night Only (6 songs, numbered to 17)
- Europe – 1982-1992 (6 songs, numbered to 17)
- Everlast – Whitey Ford Sings The Blues (6 songs, numbered to 17)
- Glenn Frey – Solo Collection (5 songs, numbered to 15)
- J. Cole – The Warm Up (5 songs, numbered to 22)
- Mashup – The Youtube Mashup Project (11 songs, numbered to 30)
- Red Hot Chili Peppers – Live In Hyde Park (11 songs, numbered to 25)
- Red Hot Chili Peppers – Slane Castle (5 songs, numbered to 18)
- Sinead O'Connor – The Lion and the Cobra (9 songs, numbered to 203)
- U2 – U2 The Best of 1990-2000 (6 songs, numbered to 17)
- Various Artists – Chronicle (9 songs, numbered to 19)
- Various Artists – The Legend Of Johnny Cash (2 songs, numbered to 15)


## 2026-11-10: trusted albums and playlist files

Spec 2026-10-24 ("Playlist files and trusted albums"). Two things the check now knows about.

**Trusted albums** are left alone: the merge suggestions and the cover upgrade skip them. An album is
trusted when it has a MusicBrainz release id, nine in ten of its songs carry recording ids, it has a
real album artist, and its files sit in one folder (or its disc sub-folders) holding no other
album's songs. An album under a title merged by a rule is never trusted. The rule lives in
`packages/server/src/catalog/trust.ts`; `scripts/library-read.ts` counts it on a database copy.

Read of shelf's database copy, 2026-11-10: **6 trusted of 1287 live albums** (the server's own
`trustedAlbums` agrees). 1240 have no release id and 41 are merged by a rule. Only 6 albums and 65
of 20,961 songs carry MusicBrainz ids at all: checked on the NAS files themselves (Kraftwerk,
Glenn Frey Live: artist and album tags, no MusicBrainz tags), so the low count is the library, not
the sync. A library tagged with Picard would be mostly trusted.

**Playlist files** (`.m3u`, `.m3u8`) under a library are found on a walk after each sync (at most
hourly unless the library changed). Each is matched to songs already in the library; nothing is
copied or retagged. Each file is sorted one of three ways (`packages/server/src/library/playlistOffer.ts`):
in a folder holding no album's songs, a playlist, offered with Add and Ignore; in an album's folder
and naming only that album's songs, the album's own track list, left alone; in an album's folder
but naming songs from elsewhere, a stray, suggested to move. Nothing reaches the playlist shelf
without Add. A file whose library has no indexed songs yet waits for the next walk.


## 2026-11-17: files cut short

**What the owner saw:** an album ended 34 seconds early. *2-12 Feel The Tide*'s header promised 3:41, and
the file held 3:07.

**How the check finds one** (`packages/server/src/library/cutShort.ts`), two ways:
- **An MP3 whose Xing or Info header promises more audio than the whole file holds.** Swept after
  each playlist-file walk, and remembered by size and modified time, so a file is read again only
  when it changes. The whole file is compared, tags included, because some taggers write the
  file's full size as the byte count. Over the owner's NAS: 6,505 of 17,638 MP3s carry such a header,
  and 4 are cut short. All four were confirmed by decoding them.
- **Any song the player hears stop 10 s or more in, well short of its length,** while its music
  is still reachable. Forgotten once it plays to its end, or its length changes.

Both are listed under **Fix in the files**, with the file's path: only a fresh copy mends them.

## 2026-11-27: "Couldn't be sure", and Leave it

**What the owner saw:** after new music was added, 166 of 180 rows were ones Shelf couldn't be sure of,
mixed in among the five that Fix all could fix. Fix all, Fix ticked and Tick all looked as if they
did nothing.

**Now:**
- **Couldn't be sure** is its own section, folded, with a note saying Fix all and Tick all leave
  these rows out. The bar above says how many it leaves out. Each row has **Try again** and
  **Leave it**, and no tick.
- **Leave it** is on every row except playlist files (Add) and lists in album folders (Ignore),
  which have buttons of their own. It takes the finding off the list and out of Fix all until what it found
  changes, for example a retag or a new cover (migration 038: `left_at`, `left_sig`). A row
  only the files can fix has Leave it and nothing else.
- **Left as they are** lists the rows left, folded, after Shelf's own corrections, each with
  **List again**.

Routes: `POST /api/library/check/leave` and `/api/library/check/list-again`, each with `{ id }`.

## 2026-11-27: covers for albums holding some of a release's songs

**What the owner saw:** four *Greatest Hits* albums kept a borrowed cover. Each lookup said "found no
cover it was sure of". Each folder holds only some of a release's songs (Queen: 9 of 17), so no
release's song count agreed, and a count is how the lookup is sure.

**How the lookup is sure now** (`packages/server/src/artprovider/musicbrainz.ts`,
`upgrade.ts`):
- When no release is sure by its count, it reads up to five candidates' song lists. It is sure
  of **every release that has each of the album's songs at the same disc and number**. That
  needs at least three songs, all numbered, and not one disc of a set.
- Titles are compared normalised, and a number written as a word counts as its digits (2026-11-29:
  Dylan's file says "Positively Fourth Street", the release "4th").
- The upgrade asks for the sleeves of **up to three releases it is sure of**, in turn, until one
  has a sleeve big enough. It no longer stops at the first (2026-11-29: Dylan's first match has no
  sleeve on the Cover Art Archive, and the second does).

Result on shelf: Queen, Springsteen and Dylan found their own covers. *Various Artists – Greatest
Hits* (songs numbered 0, 2, 14 and 15) is still not sure, and is one to Leave.


## 2026-12-09: extra copies of songs

**What the owner saw:** Guns N' Roses' *Chinese Democracy* had "dodgy tracks". It held 28 songs
instead of 14: the real ones (`01 Chinese Democracy.mp3` ..., tagged, 320 kbps) and the same 14
again as an iPod's files (`DBUJ.mp3`, `DKOJ.mp3` ...). Those have no title or number in their
tags, so they showed by their file names, and they are lower quality (about 250 kbps). The check
listed the album only as "songs not numbered ... couldn't be sure", which named the wrong problem.
The older **Duplicate copies** kind finds one file held twice in Shelf's own rows. It cannot see
two different files of one song.

Navidrome lists iPod files on 33 albums (349 files), but most are already gone from the NAS and
flagged missing. On 2026-12-09 only *Chinese Democracy* (14) and Neil Diamond's *Home Before Dark*
(1) still held a copy beside its song. The two kinds:
- **Copies of songs already there**, which this kind finds and hides. The whole album is
  affected on *Chinese Democracy*, Rammstein's *Herzeleid*, both System Of A Down albums,
  Goldfrapp's *Black Cherry*, Holst's *The Planets* and others. Most copies are identical
  (0.00 s apart); *Chinese Democracy*'s are a re-encode, 0.3 to 0.5 s apart.
- **The only copy, untitled.** Examples: Monty Python *Sings*, four Jethro Tull albums, SRV
  *Unplugged*, Bon Jovi *Have A Nice Day*. Not this kind: there is nothing to keep. Naming them
  from the release is still to do.

**How the check finds one** (`libraryKinds.ts` `extraCopies`). On one album, a file is
an **iPod copy** when its file name is four capitals (`DBUJ.mp3`) and its title is that name: no
title tag. Only that shape: many real files are named after their songs (`Back In The USSR.mp3`),
and a first try that took those for copies paired *Abbey Road*'s songs with each other by length. Each iPod copy pairs, one to one, with the named
song closest to it in length, within 1 s (lengths come in whole seconds). They are **Extra copies
of songs** only when every iPod copy pairs and none is better (a higher bitrate) than its
song. Otherwise nothing is listed. A big mix has songs of every length: *Mix of all sorts* (227
songs) pairs 20 of its 24 by chance, and a guess there would hide music. The album's other kinds
are judged without the extras, so *Chinese Democracy* is not also "songs not numbered".

**The fix, "Hide the extra copies":** each copy is hidden on Shelf's side (`hidden_at`), and the
files stay. A star, a playlist entry, the queue or the history on a copy moves to its song first.
A sync never un-hides. It is listed under **Shelf's own corrections** with Undo, which brings the
copies back. Whatever moved stays on the better copy. Bitrates come from the library from this
release on (`tracks.bit_rate`, migration 039).

## 2026-12-09: songs with no titles (an iPod's only copy)

**What it is:** the other half of the iPod files. About 160 songs are the *only* copy, as
`GZQZ.mp3` titled "GZQZ" with no number. Examples: four Jethro Tull albums, Monty Python
*Sings*, Bon Jovi *Have A Nice Day*, Kraftwerk *Autobahn*. They were listed only as "songs not
numbered".

**Duplicates elsewhere first:** an iPod copy could match the real song on another album. Every
iPod file was paired with the same artist's songs within 2 s anywhere in the library (277
pairs). Each pair was then compared by its audio: a loudness envelope over 60 s, correlated over
±3 s. Calibration: true duplicates scored 0.99, different songs 0.66 or less. Three were the same
recording. *Mix of all sorts*' `WEKK.mp3` (128k) copied its own *Don't stop believin* (129k), and
went to the NAS's `#recycle`. Two copy a song on another album (*Have A Nice Day* on *Greatest
Hits*, *Aqualung* on *Odds & Ends*), so both were kept: each album keeps its own song.

**How the check finds one:** an album with iPod files (`libraryKinds.ts` `isIpodCopy`: a
four-capital file name, titled by it) is listed as **Songs with no titles**. Those songs are left
out of "songs not numbered".

**The fix, "Name them":** the album is looked up on MusicBrainz, and each release it is sure of
is tried in turn, best first, up to 5. Editions differ: *Autobahn*'s 22-minute side, a remaster's
bonus songs. Named songs take their release songs by title. The iPod's songs are matched to the
rest all together, by length (`trackList.ts` `matchByLength`): the cheapest match in length order,
each within 3 s. They are named only if no swap of two songs, and no move to a release song left
over, comes within 2 s of as good. Titles, numbers and discs are kept as Shelf-side corrections
(a new `title` field, migration 040), with Undo.

Dry run against MusicBrainz on 2026-12-09: named *Aqualung* (11), *Heavy Horses* (9),
*Stormwatch* (9) and *J-Tull Dot Com* (1), each in its release's order. Not sure, and left listed:
- *Have A Nice Day*: two songs of one length could swap.
- *Living in the Past*, *Autobahn*, *Monty Python Sings*: no edition fits.
- The compilations (*Now 74*, *Mix of all sorts*): no release.

A first try matched song by song and refused *Heavy Horses*: its 205 s and 206 s songs each sat
near the release's 205 and 207.
