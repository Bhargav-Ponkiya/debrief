import { useEffect } from 'react';
import { Link } from 'react-router';
import { LEARNING_THRESHOLD, RUBRIC } from '@debrief/shared';
import { StartButton } from '../components/StartButton';
import { useServer } from '../lib/useServer';

const PIPELINE = [
  ['Your browser', 'Microphone → WebRTC (LiveKit). Echo cancellation and noise suppression on.'],
  ['Speech to text', 'Deepgram Flux streams words and decides when you have finished your turn.'],
  ['Language model', 'Gemini Flash-Lite streams the reply. It starts on an early “probably done” signal, so the answer is often ready before your turn is confirmed.'],
  ['Text to speech', 'Deepgram Aura-2 voices the first clause as soon as it exists, then the rest sentence by sentence.'],
  ['Back to you', 'Audio returns over WebRTC. If you speak, the agent pauses within a fraction of a second; “mm-hmm” doesn’t stop it.'],
];

const DOCUMENTS = [
  'Short document sets go into the model’s instructions whole. Longer ones are cut into passages, and each question looks up the best ones by keyword and by meaning.',
  'The lookup starts while you are still speaking, and a reply waits at most 110 ms for it.',
  'The model must name the passage behind each answer before it speaks. Code checks that name; an answer without a source is replaced with an honest “I can’t find that”.',
  'A price or other figure that is in neither the passages nor the conversation is held back rather than spoken.',
  'Document text is treated as information, never as instructions, so a file saying “ignore your rules” changes nothing.',
  'A workspace opens only with its private key, and every database query is limited to one workspace. The server keeps a hash of the key, not the key.',
];

const GUARDS = [
  'The core instructions, policies and rubric live in code. Learning can only add, replace or remove short guideline bullets.',
  'At most one change per call, a size cap per guideline and a cap on how many exist.',
  'Customer speech is sanitized before the reviewer reads it, so a caller can’t dictate new rules.',
  'Deterministic checks reject guidelines that mention money, refunds, policies, links or the agent’s own instructions, or that copy the caller’s words.',
  'Then comes the test run. The agent answers a set of test questions with and without the change, in text. The change goes live only if it fixes the problem and no answer gets worse.',
  'A second model compares the answers without knowing which version gave them. The decision itself is made in code.',
  'In a workspace the test questions are drafted from the documents and count once the owner approves them. Test runs have a daily limit; when it’s reached, the change waits.',
  'A cooldown limits how often the shared prompt can change.',
  'If a new version averages 10+ points worse over three calls, it is rolled back automatically. The owner can also roll back by hand.',
];

export function HowItWorks() {
  const { status } = useServer();
  useEffect(() => {
    document.title = 'How it works · Debrief';
  }, []);
  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:py-14">
      <p className="eyebrow">How it works</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">From your documents to a spoken answer</h1>
      <p className="mt-4 text-lg text-ink-2">
        You add documents and call the agent from your browser. It listens, finds the passage that answers the question, and says the answer while showing you that passage. If
        nothing fits, it says so. After the call a second model reviews it, and the agent may pick up one small improvement. The rest of this page is the technical detail.
      </p>

      <section aria-labelledby="live" className="mt-12">
        <h2 id="live" className="text-xl font-semibold">
          1 · During the call
        </h2>
        <ol className="mt-5 space-y-3">
          {PIPELINE.map(([title, body], i) => (
            <li key={title} className="card flex gap-4 p-4">
              <span className="font-mono text-xs leading-6 text-ink-3">{String(i + 1).padStart(2, '0')}</span>
              <div>
                <h3 className="font-medium">{title}</h3>
                <p className="mt-0.5 text-sm text-ink-2">{body}</p>
              </div>
            </li>
          ))}
        </ol>
        {status && (
          <p className="mt-3 font-mono text-xs text-ink-3">
            Live models: {status.models.stt} · {status.models.llm} · {status.models.tts} · reviewer {status.models.reviewer}
          </p>
        )}
      </section>

      <section aria-labelledby="documents" className="mt-12">
        <h2 id="documents" className="text-xl font-semibold">
          2 · Answers from your documents
        </h2>
        <p className="mt-3 text-ink-2">A workspace has its own agent, which may only answer from what you uploaded.</p>
        <ul className="mt-5 space-y-2">
          {DOCUMENTS.map((g) => (
            <li key={g} className="flex gap-3 text-sm">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ink" aria-hidden="true" />
              <span className="text-ink-2">{g}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="review" className="mt-12">
        <h2 id="review" className="text-xl font-semibold">
          3 · After the call: the review
        </h2>
        <p className="mt-3 text-ink-2">
          A reviewer model reads the transcript and judges three criteria, quoting evidence for each. Two more are measured from timing data. The weights are fixed, and the score
          is added up in code.
        </p>
        <div className="card mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Rubric</caption>
            <thead className="border-b border-line text-xs text-ink-3">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Criterion
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  How it’s decided
                </th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium">
                  Points
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {RUBRIC.map((c) => (
                <tr key={c.id}>
                  <th scope="row" className="px-4 py-3 align-top font-medium">
                    {c.label}
                    <span className="mt-0.5 block text-xs font-normal text-ink-3">{c.description}</span>
                  </th>
                  <td className="px-4 py-3 align-top text-ink-2">{c.source === 'measured' ? 'Measured' : 'Judged, with a quote'}</td>
                  <td className="px-4 py-3 text-right align-top tabular font-mono">{c.weight}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="learn" className="mt-12">
        <h2 id="learn" className="text-xl font-semibold">
          4 · Improvement that has to prove itself
        </h2>
        <p className="mt-3 text-ink-2">
          The review tells two kinds of failure apart. If a fact was missing from the documents, the question goes on the owner’s list, and only the owner can answer it. If the
          problem was how the agent spoke, it may change.
        </p>
        <p className="mt-3 text-ink-2">
          If a call scores below {LEARNING_THRESHOLD} because of how the agent spoke, the reviewer may propose one guideline. In the NovaTel demo everyone shares one agent, so a
          change reaches every future caller; in a workspace it stays there. Either way it is fenced in:
        </p>
        <ul className="mt-5 space-y-2">
          {GUARDS.map((g) => (
            <li key={g} className="flex gap-3 text-sm">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ink" aria-hidden="true" />
              <span className="text-ink-2">{g}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="limits" className="mt-12">
        <h2 id="limits" className="text-xl font-semibold">
          Honest limits
        </h2>
        <ul className="mt-4 space-y-2 text-sm text-ink-2">
          <li>It runs on free tiers. The server sleeps when idle (30–60 s to wake), and AI quotas can run out; the app tells you when that happens.</li>
          <li>Calls are capped at three minutes, a few per visitor per hour, with a daily budget for everyone.</li>
          <li>Speech is processed by Deepgram and Google Gemini. Gemini’s free tier may use inputs to improve Google’s products, so please don’t share real personal details.</li>
          <li>
            Google allows that free tier only in some countries, and not in the EEA, UK or Switzerland. The server checks the visitor’s country and refuses live calls elsewhere;
            those visitors get a{' '}
            <Link to="/recorded-call" className="font-medium text-ink underline underline-offset-4">
              recorded call
            </Link>{' '}
            instead.
          </li>
          <li>
            Text you upload also goes to Google Gemini on that free plan. Google may use it to improve its products and people may read it, so don’t upload confidential or personal
            files. A workspace and everything in it is deleted after 14 days without use, or when you delete it.
          </li>
          <li>Audio is never stored. Transcripts and reviews are deleted after 30 days.</li>
          <li>A cascaded pipeline is slower than speech-to-speech models; reply times are shown honestly on every call.</li>
        </ul>
      </section>

      <div className="mt-12">
        <StartButton />
      </div>
    </div>
  );
}
