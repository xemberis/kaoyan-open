import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  getVocabSnapshot,
  mountOptionalVocabPack,
  submitVocabReview,
  toggleOptionalVocabPack,
  VocabProgressConflictError,
  type OptionalVocabWordItem,
} from "@kaoyan-open/app-core";
import {
  applyRestoreBundle,
  exportUserBundle,
  openDatabase,
  previewRestoreBundle,
  stableStringify,
  upsertUserNoteRecord,
  VocabReviewInputSchema,
} from "@kaoyan-open/kernel-schema";

const alpha = "fixture-alpha";
const beta = "fixture-beta";
const word = (wordId: string, partOfSpeech: string, meaning: string): OptionalVocabWordItem => ({
  word_id: wordId, word: "bank", phonetic: "", part_of_speech: partOfSpeech, meaning,
  example: "", example_status: "redacted_unlicensed", word_root: "",
  synonyms: [], frequency: 10, syllabus_covered: true, tags: [],
});

function makeFixture(t: { after: (cleanup: () => void) => void }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kaoyan-open-b22-"));
  const packs = path.join(root, "optional-packs");
  const written = new Set<string>();
  t.after(() => {
    for (const file of written) fs.unlinkSync(file);
    for (const id of [alpha, beta]) {
      const dir = path.join(packs, id);
      if (fs.existsSync(dir)) fs.rmdirSync(dir);
    }
    fs.rmdirSync(packs);
    fs.rmdirSync(root);
  });
  return {
    root,
    writePack(id: string, version: string, words: OptionalVocabWordItem[]) {
      const dir = path.join(packs, id);
      fs.mkdirSync(dir, { recursive: true });
      const manifest = {
        pack_id: id, pack_version: version, schema_version: "1.0.0",
        subject_group: "english", title: "合成词卡", optional_flag: true,
        license: "CC0", source_note: "本地合成测试",
        counts: { total_words: words.length, syllabus_words: words.length, cleared_examples: 0, redacted_examples: words.length },
        rights: { allow_display: true, allow_in_app_forward: false, allow_external_processing: false, allow_training: false },
      };
      const rightsAudit = { pack_id: id, audit_version: "fixture", personal_progress_stripped: true };
      const checksum = createHash("sha256")
        .update(stableStringify({ manifest, rightsAudit, words })).digest("hex");
      for (const [name, data] of Object.entries({
        "manifest.json": { ...manifest, checksum_sha256: checksum },
        "rights-audit.json": rightsAudit,
        "words.json": words,
      })) {
        const file = path.join(dir, name);
        fs.writeFileSync(file, JSON.stringify(data));
        written.add(file);
      }
    },
  };
}

test("vocab cannot overwrite another pack's installed or offline-restored progress", (t) => {
  const fixture = makeFixture(t);
  const sharedId = "fixture-global-bank";
  fixture.writePack(alpha, "1.0.0", [word(sharedId, "n.", "合成甲义")]);
  fixture.writePack(beta, "1.0.0", [word("fixture-beta-own", "n.", "合成乙独有"), word(sharedId, "v.", "合成乙义")]);
  const now = Date.UTC(2028, 0, 10, 12);
  const clock = t.mock.method(Date, "now", () => now);
  const source = openDatabase(":memory:");
  const target = openDatabase(":memory:");
  const offline = openDatabase(":memory:");
  try {
    mountOptionalVocabPack(target, beta, fixture.root);
    assert.ok(submitVocabReview(target, { word_id: sharedId, rating: "hard" }));
    const original = exportUserBundle(target);
    clock.mock.mockImplementation(() => now + 60_000);
    mountOptionalVocabPack(source, alpha, fixture.root);
    assert.ok(submitVocabReview(source, { word_id: sharedId, rating: "easy" }));
    upsertUserNoteRecord(source, {
      user_alias: "local-learner", exam_scope_id: "fixture-scope", concept_id: null,
      title: "合成备份检查", content: "用于确认冲突时整次恢复保留原状", now: now + 60_000,
    });
    const bundle = exportUserBundle(source);
    const preview = previewRestoreBundle(target, bundle);
    const applied = applyRestoreBundle(target, bundle);
    const after = exportUserBundle(target);

    assert.equal(applyRestoreBundle(offline, bundle).applied, true);
    let mountRejected = false;
    try {
      mountOptionalVocabPack(offline, beta, fixture.root);
    } catch (error) {
      mountRejected = /词条|编号|进度/.test(String(error));
    }
    const remainingPacks = offline.prepare("SELECT pack_id FROM vocab_packs").pluck().all();
    t.diagnostic(JSON.stringify({
      valid: preview.valid, applied: applied.applied,
      targetOwner: after.data.vocab_progress?.[0]?.pack_id,
      targetNotes: after.data.user_notes.length,
      mountRejected, remainingPacks,
    }));

    assert.equal(preview.valid, false);
    assert.equal(applied.applied, false);
    assert.match(preview.errors.join(" "), /词条|编号|进度/);
    assert.deepEqual(applied.errors, preview.errors);
    assert.deepEqual(after.data, original.data);
    assert.equal(mountRejected, true);
    assert.deepEqual(remainingPacks, []);
    assert.equal(offline.prepare("SELECT COUNT(*) FROM vocab_words").pluck().get(), 0);
    assert.deepEqual(exportUserBundle(offline).data.vocab_progress, bundle.data.vocab_progress);
    mountOptionalVocabPack(offline, alpha, fixture.root);
    assert.equal(getVocabSnapshot(offline, { repoRoot: fixture.root }).browseItems[0].reps, 1);

    // Simulate an existing mismatched row created before the restore guard existed.
    target.prepare("UPDATE vocab_progress SET pack_id = ? WHERE word_id = ?").run(alpha, sharedId);
    const oldCrossed = exportUserBundle(target);
    const visible = getVocabSnapshot(target, { repoRoot: fixture.root }).browseItems.find(({ word_id }) => word_id === sharedId);
    assert.equal(visible?.reps, 0);
    assert.throws(() => submitVocabReview(target, { word_id: sharedId, rating: "easy" }), VocabProgressConflictError);
    assert.deepEqual(exportUserBundle(target).data, oldCrossed.data);
  } finally {
    source.close();
    target.close();
    offline.close();
  }
});

test("vocab keeps same-spelling senses separate and counts only current cards after upgrade", (t) => {
  const fixture = makeFixture(t);
  const noun = word("fixture-alpha-bank-n", "n.", "合成名词");
  const verb = word("fixture-alpha-bank-v", "v.", "合成动词");
  const other = word("fixture-beta-bank-n", "n.", "另一合成包");
  fixture.writePack(alpha, "1.0.0", [noun, verb]);
  fixture.writePack(beta, "1.0.0", [other]);
  const now = Date.UTC(2028, 0, 10, 12);
  const clock = t.mock.method(Date, "now", () => now);
  const db = openDatabase(":memory:");
  try {
    mountOptionalVocabPack(db, alpha, fixture.root);
    mountOptionalVocabPack(db, beta, fixture.root);
    assert.ok(submitVocabReview(db, { word_id: noun.word_id, rating: "easy" }));
    let snapshot = getVocabSnapshot(db, { repoRoot: fixture.root, query: "bank" });
    assert.deepEqual(snapshot.browseItems.map(({ word_id, reps }) => [word_id, reps]), [
      [noun.word_id, 1], [verb.word_id, 0],
    ]);
    assert.equal(toggleOptionalVocabPack(db, alpha, false).ok, true);
    assert.equal(submitVocabReview(db, { word_id: noun.word_id, rating: "easy" }), null);
    snapshot = getVocabSnapshot(db, { repoRoot: fixture.root });
    assert.equal(snapshot.activePack?.pack_id, beta);
    assert.deepEqual(snapshot.browseItems.map(({ word_id, reps }) => [word_id, reps]), [[other.word_id, 0]]);
    assert.equal(toggleOptionalVocabPack(db, alpha, true).ok, true);
    assert.ok(submitVocabReview(db, { word_id: verb.word_id, rating: "again" }));

    const oldBundle = exportUserBundle(db);
    fixture.writePack(alpha, "2.0.0", [{ ...noun, meaning: "原名词的合成释义勘误" }]);
    mountOptionalVocabPack(db, alpha, fixture.root);
    clock.mock.mockImplementation(() => now + 60 * 60_000);
    assert.equal(applyRestoreBundle(db, oldBundle).applied, true);
    snapshot = getVocabSnapshot(db, { repoRoot: fixture.root });
    t.diagnostic(JSON.stringify({ stats: snapshot.stats, stored: exportUserBundle(db).data.vocab_progress?.length }));
    assert.equal(snapshot.stats.totalWords, 1);
    assert.equal(snapshot.stats.studiedWords, 1);
    assert.equal(snapshot.stats.dueWords, 0);
    assert.equal(snapshot.browseItems[0].word_id, noun.word_id);
    assert.equal(snapshot.browseItems[0].reps, 1);
    assert.equal(exportUserBundle(db).data.vocab_progress?.length, 2);
  } finally {
    db.close();
  }
});

test("vocab scores the displayed installation and rejects an unrated ID reused after switching packs", (t) => {
  const fixture = makeFixture(t);
  const reused = "fixture-reused-unrated";
  fixture.writePack(alpha, "1.0.0", [word(reused, "n.", "旧包合成名词")]);
  fixture.writePack(beta, "1.0.0", [
    word(reused, "v.", "新包合成动词"),
    word("fixture-beta-noun", "n.", "新包另一词义"),
  ]);
  const db = openDatabase(":memory:");
  try {
    const source = mountOptionalVocabPack(db, alpha, fixture.root);
    const displayed = getVocabSnapshot(db, { repoRoot: fixture.root }).queue[0];
    const expectedIdentity = { pack_id: alpha, pack_version: "1.0.0", pack_checksum: source.checksum };
    const staleRequest = VocabReviewInputSchema.parse({ word_id: displayed.word_id, rating: "easy", ...expectedIdentity });

    fixture.writePack(alpha, "2.0.0", [word("fixture-alpha-other", "n.", "原包换版后另一张卡")]);
    mountOptionalVocabPack(db, alpha, fixture.root);
    const target = mountOptionalVocabPack(db, beta, fixture.root);
    toggleOptionalVocabPack(db, alpha, false);
    let rejected = false;
    try {
      submitVocabReview(db, staleRequest);
    } catch {
      rejected = true;
    }
    const readAttempts = () => Number(db.prepare("SELECT COUNT(*) FROM stage_events WHERE event_source = 'vocab_card_review'").pluck().get());
    t.diagnostic(JSON.stringify({
      rejected, events: readAttempts(), rows: exportUserBundle(db).data.vocab_progress?.map(({ pack_id, reps }) => ({ pack_id, reps })),
      displayedVersion: displayed.pack_version,
    }));
    assert.equal(rejected, true);
    assert.equal(readAttempts(), 0);
    assert.equal(displayed.pack_version, expectedIdentity.pack_version);
    assert.equal(displayed.pack_checksum, expectedIdentity.pack_checksum);

    fixture.writePack(beta, "2.0.0", [word(reused, "v.", "仍未安装的新版文本")]);
    const visible = getVocabSnapshot(db, { repoRoot: fixture.root });
    assert.equal(visible.activePack?.pack_version, "2.0.0");
    assert.deepEqual(visible.queue.map((item) => [item.pack_id, item.pack_version, item.pack_checksum]), [
      [beta, "1.0.0", target.checksum], [beta, "1.0.0", target.checksum],
    ]);
    const request = {
      word_id: reused, rating: "easy" as const,
      pack_id: beta, pack_version: "1.0.0", pack_checksum: target.checksum,
    };
    assert.equal(submitVocabReview(db, request)?.reps, 1);
    assert.equal(submitVocabReview(db, request)?.reps, 2);
    assert.equal(submitVocabReview(db, { ...request, word_id: "fixture-beta-noun" })?.reps, 1);

    fixture.writePack(beta, "1.0.0", [word(reused, "v.", "同版勘误后内容")]);
    const sameVersion = mountOptionalVocabPack(db, beta, fixture.root);
    assert.notEqual(sameVersion.checksum, target.checksum);
    assert.throws(() => submitVocabReview(db, request), /卡片|刷新/);
    assert.equal(readAttempts(), 3);
    assert.equal(submitVocabReview(db, { ...request, pack_checksum: sameVersion.checksum })?.reps, 3);
    assert.equal(submitVocabReview(db, { word_id: reused, rating: "easy" })?.reps, 4);
  } finally {
    db.close();
  }
});
