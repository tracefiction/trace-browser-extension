# Test fixtures

AO3 and FanFiction.net pages for the parser tests. The extension never sends any of this; what it does send is in the main README.

These pages keep the sites' real page structure, so the parsers have to cope with everything around the story, but the stories on them are made up:

- `ao3_story.html`: an AO3 chapter page.
- `ao3_listing.html`: an AO3 tag listing, with its filters.
- `ao3_bookmarks.html`: a signed-in reader's AO3 bookmarks.
- `ffn_story.html`, `ffn_story_mobile.html`: a FanFiction.net chapter, desktop and mobile.
- `ffn_listing.html`, `ffn_listing_mobile.html`: FanFiction.net category listings, desktop and mobile.

Their stories are the sample stories, in public-domain fandoms (Pride and Prejudice, Persuasion, Sherlock Holmes, Les Misérables), plus podfics and translations of them. The chapter text is public-domain text: the first chapter of Pride and Prejudice and the opening of "A Scandal in Bohemia". Names, ids and numbers are invented, and the ids are larger than any the sites have issued.

The rest are made up for the tests, with public-domain fandoms and invented titles, names and text:

- `end-of-story/`: end-of-story placement.
- `ao3-work-summary/`: the work summary (chapter 1, a later chapter with its own summary, Entire Work and a one-shot).
- `ao3-author/`: the author (an anonymous work, a co-authored one shown under a pseud, and a bookmarks page with both).
- `ao3_history.html`: an AO3 reading history page.
- `ao3_collection_listing.html`: an AO3 collection's story listing, whose links carry the `/collections/<name>` prefix (an anonymous gift, a co-authored story and a plain `/works/` link).
- `ao3_adult_content_notice.html`: the notice AO3 shows before a work that may have adult content.
- `ffn_story_not_found_mobile.html`: a FanFiction.net story that no longer exists.
- `ffn-author/`: FanFiction.net author story lists, mobile and desktop. The desktop profile lists favourites before the author's own stories.

`safari-readiness-report-v1.json` is the readiness report the background sends to the Trace app. A runtime test checks the module produces exactly this, and a Swift test checks the app's codec reads it, so the two sides can't drift apart. Its ids are invented.
