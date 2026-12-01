// Several (state, yes/no question) pairs in ONE ONNX run. laya-core.js's systemOne batches many questions over one
// state; pass B needs one question over many states (one per sentence), so this builds the batch itself with the
// same sequence builder, collation and temperature as laya-core.js.
import { toInternal, buildSequence, collate, clampTemperature, tempBucket } from "./laya-core.js";

const QT_NOUL = 2;

/** @returns number[] p(yes) for each item. items: [{ state, question: { type: "noul", instructions } }] */
export async function noulMany(laya, items) {
  if (!items.length) return [];
  const cfg = laya.cfg, ort = laya.ort;
  const seqs = items.map(({ state, question }) => {
    const q = toInternal(question);
    const { ids, markers } = buildSequence(laya.tok, laya.sp, state, q, cfg.max_len ?? 512, cfg.head_max_len ?? 192);
    return { ids, markers, qtype: QT_NOUL };
  });
  const b = collate(seqs, laya.sp.pad);
  const feeds = {
    input_ids: new ort.Tensor("int64", b.ids, [b.n, b.L]),
    attention_mask: new ort.Tensor("int64", b.att, [b.n, b.L]),
    marker_pos: new ort.Tensor("int64", b.mpos, [b.n, b.kmax]),
    marker_mask: new ort.Tensor("bool", b.mmask, [b.n, b.kmax]),
    qtype: new ort.Tensor("int64", b.qtype, [b.n]),
  };
  const out = await laya.session.run(feeds);
  const logits = out.logits.data;
  const t = clampTemperature(cfg.temperature_by_options?.[tempBucket(QT_NOUL, 2)] ?? cfg.temperature[QT_NOUL]);
  return seqs.map((_, r) => {
    const z0 = logits[r * b.kmax] / t, z1 = logits[r * b.kmax + 1] / t;
    const m = Math.max(z0, z1);
    const e0 = Math.exp(z0 - m), e1 = Math.exp(z1 - m);
    return Math.round((e1 / (e0 + e1)) * 1e4) / 1e4;
  });
}

/** Attach laya.noulMany, sharing the same one-at-a-time queue as systemOne (one ONNX session runs one call at a time). */
export function withBatch(laya) {
  const one = laya.systemOne.bind(laya);
  let queue = Promise.resolve();
  const serial = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };
  laya.systemOne = (s, q) => serial(() => one(s, q));
  laya.noulMany = (items) => serial(() => noulMany(laya, items));
  return laya;
}
