import { describe, expect, it, vi } from 'vitest';
import { alignmentToWordMarks } from '../../src/providers/elevenlabs';
import {
  parseSpeechifySpeechMarks,
  parseSpeechifyTimestampSSE,
  SpeechifyAIProvider,
} from '../../src/providers/speechify';
import { ProviderError } from '../../src/providers/types';

describe('SpeechifyAIProvider & speech_marks parsers', () => {
  it('recursively extracts sorted word marks from nested multi-sentence speech_marks', () => {
    const marks = parseSpeechifySpeechMarks({
      type: 'document',
      chunks: [
        {
          type: 'sentence',
          start: 0,
          end: 6,
          start_time: 0,
          end_time: 400,
          value: 'Hello.',
          chunks: [
            { type: 'word', start: 0, end: 6, start_time: 0, end_time: 400, value: 'Hello.' },
          ],
        },
        {
          type: 'sentence',
          start: 7,
          end: 13,
          start_time: 450,
          end_time: 900,
          value: 'World!',
          chunks: [
            { type: 'word', start: 7, end: 13, start_time: 450, end_time: 900, value: 'World!' },
          ],
        },
      ],
    });

    expect(marks).toEqual([
      { start: 0, end: 6, startTimeMs: 0, endTimeMs: 400, value: 'Hello.' },
      { start: 7, end: 13, startTimeMs: 450, endTimeMs: 900, value: 'World!' },
    ]);
  });

  it('parses SSE stream/with-timestamps frames into merged audio and marks', () => {
    const b64A = Buffer.from('ABC').toString('base64');
    const b64B = Buffer.from('DEF').toString('base64');
    const sse = [
      'event: speech.chunk',
      `data: {"type":"speech.chunk","audio":"${b64A}","speech_marks":[{"type":"word","start":0,"end":2,"start_time":0,"end_time":200,"value":"Hi"}]}`,
      '',
      'event: speech.chunk',
      `data: {"type":"speech.chunk","audio":"${b64B}","speech_marks":[{"type":"word","start":3,"end":8,"start_time":210,"end_time":500,"value":"there"}]}`,
    ].join('\n');

    const parsed = parseSpeechifyTimestampSSE(sse);
    expect(Buffer.from(parsed.audioBytes).toString('utf8')).toBe('ABCDEF');
    expect(parsed.speechMarks.map((m) => m.value)).toEqual(['Hi', 'there']);
  });

  it('paginates /v1/voices and sorts personal clones before staff picks', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            voices: [
              {
                id: 'harper_32',
                type: 'shared',
                display_name: 'Harper',
                locale: 'en-US',
                gender: 'female',
                staff_pick_rank: 1,
                models: [{ name: 'simba-3.5' }, { name: 'simba-3.2' }],
              },
            ],
            has_more: true,
            next_cursor: 'page2',
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            voices: [
              {
                id: 'my-clone',
                type: 'personal',
                display_name: 'My Cloned Voice',
                locale: 'en-US',
                models: [{ name: 'simba-3.5' }],
              },
            ],
            has_more: false,
            next_cursor: null,
          }),
          { status: 200 }
        )
      );

    const provider = new SpeechifyAIProvider(
      {
        apiKey: 'sk_test_123',
        baseUrl: 'https://api.speechify.ai',
        model: 'simba-3.5',
        voiceId: 'harper_32',
        language: 'en-US',
        textNormalization: true,
        loudnessNormalization: true,
      },
      fetchMock
    );

    const voices = await provider.listVoices();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(voices.map((v) => v.id)).toEqual(['my-clone', 'harper_32']);
  });

  it('synthesizes with language pinning and classifies 401 auth errors cleanly', async () => {
    const audioB64 = Buffer.from('FAKE_MP3_BYTES').toString('base64');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            audio_data: audioB64,
            audio_format: 'mp3',
            billable_characters_count: 11,
            speech_marks: {
              type: 'sentence',
              chunks: [
                { type: 'word', start: 0, end: 5, start_time: 0, end_time: 300, value: 'Hello' },
                { type: 'word', start: 6, end: 11, start_time: 300, end_time: 700, value: 'world' },
              ],
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

    const provider = new SpeechifyAIProvider(
      {
        apiKey: 'sk_test_123',
        baseUrl: 'https://api.speechify.ai',
        model: 'simba-3.5',
        voiceId: 'harper_32',
        language: 'en-US',
        textNormalization: true,
        loudnessNormalization: true,
      },
      fetchMock
    );

    const res = await provider.synthesize({
      text: 'Hello world',
      voiceId: 'harper_32',
      model: 'simba-3.5',
    });

    expect(res.billableChars).toBe(11);
    expect(res.speechMarks.length).toBe(2);
    const reqInit = fetchMock.mock.calls[0][1];
    const sentBody = JSON.parse(String(reqInit?.body));
    expect(sentBody.language).toBe('en-US');
    expect(sentBody.options).toEqual({
      text_normalization: true,
      loudness_normalization: true,
    });

    await expect(
      provider.synthesize({ text: 'Fail', voiceId: 'harper_32', model: 'simba-3.5' })
    ).rejects.toThrow(ProviderError);
  });

  it('converts ElevenLabs character alignment arrays into WordMark[]', () => {
    const marks = alignmentToWordMarks({
      characters: ['H', 'i', ' ', 'A', 'I'],
      character_start_times_seconds: [0.0, 0.1, 0.2, 0.3, 0.4],
      character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.55],
    });
    expect(marks).toEqual([
      { start: 0, end: 2, startTimeMs: 0, endTimeMs: 200, value: 'Hi' },
      { start: 3, end: 5, startTimeMs: 300, endTimeMs: 550, value: 'AI' },
    ]);
  });
});
