# A second read of the same pull request

Read this before step 3 of a run where `items --json` already showed a record, which is every `--full` run and every
run started again after the head moved. A first run skips it.

## A second `record` adds; it corrects nothing

`aidrian pr product-feedback record` appends. A second one adds its items beside the earlier read's, and takes nothing
away. So a fresh read of a branch that has meanwhile settled what the first read raised leaves **more** owed than
before, not less: the earlier read's choices stay owed, and the new read's land beside them.

There is no reset and no in-place correction. `--supersede` is the one sanctioned way to say that this run's
product-manager read replaced the earlier one.

## The command

```sh
aidrian pr product-feedback record '<pr>' --items <items file> --supersede --read-head <head> --read-base '<base>'
```

A branch name may hold a space or a shell metacharacter, so `<base>` goes in single quotes in every command here, as
`<pr>` does, and the whole value stays one argument. Git allows a `'` in a branch name too, such as `release/o'brien`:
close the quote, escape that one character, and open it again, `'release/o'\''brien'`, which is still one argument and
needs no change to the run. Only the quoting changes; the value given is always the base `pr resolve` reported.

- `--read-head <head>` and `--read-base <base>` are what step 2's read was of: the `head` and `base` of one
  `aidrian pr resolve '<pr>'`, taken together, before step 1. Give those same values here: a reading taken after the
  walk would say nothing about what the product manager read. Both, because a read is of a diff and a diff is a base
  against a head, so a retarget that leaves the head alone still moves the read.
  `record` refuses when gh reports either differently, which means the pull request changed under the read. Then take
  the pair again, from a new `aidrian pr resolve '<pr>'`, **and** read `aidrian pr product-feedback items '<pr>' --json`
  again, **before** starting again from step 1, and walk the new comparison. Both, for two reasons: restarting with the
  saved pair meets the same refusal however often it runs, since those values are what moved; and the record may have
  gained items meanwhile, so a retry on the old `items --json` can read itself as a first run, record with no
  `--supersede`, and append to a read it meant to replace, which is the trap this page exists for.
  `--supersede`, `--read-head`, and `--read-base` go together; no flag is taken without `--supersede`.
  `record` reads the pull request once more right before it writes, so the refusal can also come after the walk, and it
  refuses too when another session changed the record in that window. Then read `items --json` again and take step 2's
  product read again over the items it now lists, before superseding any of them: never re-send the read it refused,
  which never saw whatever that other session added and would supersede an item it was never of.
  A write that left the record as it was, such as a comment edit, passes: the refusal needs changed contents.
  What they do not bind is the patch: `diff.patch` is one file a later `diff` call replaces. So read the diff step 2 of
  this run wrote, never one from an earlier run (docs/config.md § Product feedback states this residual).
- `--report <report file>` goes with it as on a first run, and `--items` lists the persona findings as well.
- `--read-by product-manager` says this run's product read found nothing, which a run carrying a persona report gives
  beside its `--report`. Without a report and with nothing found at all, the run is
  `--none-found --read-by product-manager --supersede --read-head <head> --read-base '<base>'`.
- `--supersede` needs this run's own product read, named by its items or by `--read-by product-manager`: a run that
  walked personas and took no product read may not give it.

## What it does, and does not do

- A product-manager item is marked with this read, and owed nothing, when the earlier read found it, no input of this
  read matched **that item**, and nobody has decided it. The match is on the item, not the title. A run records one
  item a title, so a title the items file gives twice is one item at the higher kind; only a record written before
  that can hold two items with one title, and there the match takes the first, so a read returning that title can
  leave the first and mark the second.
  `status` leaves it out, and `items --json` gives its `state` as `superseded` with the
  read under `superseded`, so the comment and the reply can tell a superseded read from the live one. The `head` there
  is the one given as `--read-head`, which the record ties to no patch, and the mark carries no base either, so it says
  neither which comparison was reviewed nor that retiring the item was right. Report such an item as one **this read
  carries a superseded mark**, never as one the read found settled, one it did not raise, or one it recorded no finding
  under: the match is by title alone, so a finding this read reworded or split retires the item it covers just as a
  finding it missed retires one it never weighed, and where two items carry one title the match takes the first, so the
  read can have returned that title and marked the other. The mark does not say which happened.
- Nothing is dropped. Every item stays in the record, and the mark names the read that first retired the item; a later
  read that does not find it either leaves that mark as it is. The record keeps the mark that stands, not a history of
  every read: a read that finds the item again takes the mark off, so a retirement after that names only its own read.
- No decision is touched. An item holding any final decision, the Human's or a verdict, is left exactly as it stands
  and is never marked, so a supersede writes no answer and removes none.
- A run that finds the gap again takes the mark off, since that read did find it, and the item is owed as it was.
- No persona item is ever marked: a persona read is one walk's personas, and an item another walk never reached is no
  evidence about it. A later report accounts for an earlier finding through its sidecar's `carried_forward`, which the
  `persona-audit` skill writes.

Report the superseded items in the reply by title, and say of each only that it carries a superseded mark. Claim nothing
about what the read concluded, and do not say the read raised no finding under that title: a mark does not establish
even that, since where two product-manager items carry one title the match takes the first, so this read can have
returned that title and marked the other item.

Which of them this run marked, take from the `record` line: it names them by id, and they are exactly this run's marks.
Where it prints no superseding clause at all, this run marked none — earlier marks it left standing are not in the
clause, and a run that marks one new item prints that one while leaving the rest as they were.
`items --json` lists every item that stands marked, earlier reads' included, since a mark a later read does not clear
stays, and it carries no field tying a mark to the run that made it. So report the ids that line names as this run's,
and any other marked item as one that stands marked from an earlier read.
