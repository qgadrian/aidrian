# Filing an issue from a finding

For both issue drafts and duplicate comments, remove local paths and screenshot file names from all draft text,
including evidence, titles, steps and quotes, before passing it on. Never send report file names or `audit_key`
to the tracker. Keep them private for lookup only.
Use only a safe remote URL free of local paths and original file names, with a neutral caption and alt text
such as “Screenshot 1”. Never paste returned Markdown. If the name or URL cannot be verified safe, omit the
attachment and say “Screenshot evidence remains local.”
For a duplicate comment, use only existing links that pass this check or the same fallback. A request
to comment does not authorize an upload. Stop here for duplicates.

## New issues

- Before the first draft of a run, check that every label of `search_labels` and the items' `labels` exists in the
  tracker. In `confirm`, ask the Human once to create the missing ones, all in one question, and create them only
  after that yes. In `auto`, leave the missing ones out of every issue, and name them in the summary.
- Pass the cleaned finding and evidence to the issue writer with `labels` and `source` from `pending --json`.
  Use the supplied labels only. Never fill missing persona labels from the report name or report metadata.
  Keep `source` as given; never append raw item text. Pass only `tracker_key` for the deduplication footer.
- Before a draft states what a rule is, calls itself a conformance fix, or says "no new product decision", the finding
  has a `breaks` verdict, as [deciding.md](deciding.md) § A rule verdict says. The body carries the verdict's quote and
  its `path#section`, from the item's `verdict` in `pending --json`. After `conforms` or `silent`, the body builds what
  the Human decided, `verdict.settled.reason`, and says so, and never calls the change a conformance fix.
- Pass a priority `pending` shows as the issue's priority, and a `decided` finding's decision in its body.
- In `confirm`, the skill shows the draft, creates the issue after the Human approves it, and only then may create a
  missing label the Human approved. In `auto`, it creates the issue at once and leaves a missing label out.
  A tracker without labels: the labels go in the body.
- Look up each cited screenshot privately from `<state>/audits/<evidence path>`.
  Only for an already authorized upload, use a neutral upload name such as `image-1.png` with GitHub's
  `gh image` after `pr-screenshot` preflight or the host's Linear file upload. Never request extra permissions.
  Check the name before uploading and the returned URL before publishing, as above.
  If upload is unavailable or fails, say only “Screenshot evidence remains local.”
