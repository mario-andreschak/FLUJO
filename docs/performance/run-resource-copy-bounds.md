# Bounded run-resource copies

`copyRunResourceToConversation` copies subflow and meeting media into the
destination conversation's ownership scope. Previously it called the ordinary
full-file reader, encoded the payload into text/base64, and passed that value to
the ordinary writer, which decoded another complete buffer. The same 32 MiB
binary resource could therefore retain two full buffers plus its base64 string
during promotion.

Copies now open the source once and stream its initial snapshot through one
reusable **64 KiB** buffer into a new exclusive destination file. The complete
SHA-256 is calculated over the copied bytes. Partial reads and writes are handled;
short EOF, changed exact size/mtimeNs/ctimeNs, and I/O failures prevent publication.
Source admission and final descriptor checks use BigIntStats; only the already
safe, quota-admitted size becomes a numeric read offset. A pathname replacement
cannot substitute unchecked source bytes. A rename that changes descriptor ctime
(including on Linux) refuses publication; if descriptor metadata stays identical,
the original opened bytes remain coherent. Deliberately restoring every checked
timestamp on an in-place rewrite remains outside this snapshot guarantee.

The destination is created exclusively, and its named identity is checked before
publication. On failure, cleanup compares the created descriptor's exact device
and inode with a regular, single-link, non-symlink named file before unlinking.
An observed foreign replacement is preserved, following the atomic writer's
existing best-effort cleanup pattern. Node's separate lstat/unlink calls are not
an OS-atomic conditional unlink; unknown identity leaves the file for recovery.

The actual source descriptor size is charged against the existing settings:
**50 MiB per resource and 256 MiB per conversation by default**. Both checks
precede buffer allocation and destination creation. The conversation check,
complete payload write, named overwrite and index publication use the same
serialized transaction as ordinary resource writes. Conversation occupancy is
still accounted from persisted index entries. MIME/kind/encoding, archive metadata,
source origin and producer lineage remain present; destination identity and
empty read/verification lineage follow the existing copy contract. Links keep
their original remote origin without a payload copy.

Copies take turns in the shared line `run resources: copies`
(`src/utils/waitingLine.ts`): one per processor, at least four. A copy that finds
no free place waits; it is never skipped for that. While it waits it has loaded
no index, opened no payload file and allocated no buffer.

Workspace mutation admission comes before copy admission. A new copy waiting
behind a recovery snapshot cannot reserve a slot required by an already admitted
mutation that the snapshot is draining. A free place goes to the copy that has
waited longest.

The index cache is published only after the atomic index write succeeds. On a
failed or ambiguous write, the cache entry is invalidated and the next operation
reloads disk. An ambiguous index failure preserves both old and new payloads:
deleting the new payload could remove bytes already referenced by a completed
rename. Recovery cleanup of unreferenced complete payloads remains separate.

Source qualification uses default quotas and a real 32 MiB file with misleading
small source-index metadata. Additional fixtures cover quota refusal before
copy I/O, concurrent conversation checks, partial I/O, text/archive lineage,
source replacement/growth/truncation, named overwrite/hard links, destination
failure and foreign replacements during write/close, nanosecond changes hidden
by numeric rounding, index failures before/after rename, empty/missing/nonregular files,
more copies than places, and recovery snapshot ordering. Destination occupancy fixtures
explicitly populate the index's accounting values; they are not a runtime memory
workload. Whole-file promotion, stale source-size accounting, excess admission,
incorrect snapshot ordering and premature index-cache publication are behavioral
negative controls to retain with exact-head qualification. Rounded timestamp
checks, blind failed-copy unlinking, and omitted destination identity checks are
additional negative controls for the precision/cleanup follow-up.

The copy buffers use **64 KiB for each copy at work**; this does not include
index/metadata objects, filesystem/kernel buffers, ordinary reads/writes, media
hydration, transcripts, model/SDK clones or archive queues. It is not the #569
whole-process runtime envelope. Integrated Linux/Windows checks, large-context
allocation/RSS profiles, the proposed 24-hour runtime budget, original #520
provider workload, elapsed Persona gates, installed/manual use and independent
A- acceptance remain open. This slice does not change the eight-file original
provider source receipt or reduce configured flow parallelism.
