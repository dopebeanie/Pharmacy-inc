#!/usr/bin/env python3
"""Import the artist's audio/cover and a Genius snapshot; rebuild the catalog.

Usage: python docs/tools/import-pharmacy-3.py --source AUDIO_DIR --cover COVER.jpg --snapshot genius.json
Requires: pip install mutagen
"""
import argparse
import json
import re
import shutil
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE_FILES = [
    '001_Style.mp3', 'Pharmacy III.mp3',
    'lxstensxul_—_«PHARMACY_MEMORIES_prod_by_foreless_mp3».mp3',
    'The Blood Within 3 (Track).mp3', 'givememoney.mp3', '@darklight.mp3',
    'так хотели.mp3', 'похуй фарма3.mp3', '@darklight 2.mp3', 'tomahawk.mp3',
    'poisonluv_—_«РОСКОМНАДЗОР_prod_by_pxlsdead».mp3',
    'lxstensxul. — «kxnda shvke».mp3', 'Домой.mp3', 'Dante (ft. scaredise).mp3',
    'Van Cliff.mp3', 'Tranxx 2 (Track).mp3', 'Nightmare at school.mp3',
    'Pharmacist.mp3', 'paranoia +w2s 4.mp3', 'dikonaprimer.mp3',
    'Let Go Theme 4.mp3', 'TEETH.mp3', 'ЛОСТЕНСОУЛ — «Schizo».mp3',
    'haunt.mp3', 'KYFC.mp3',
]

class LyricsText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == 'br':
            self.parts.append('\n')

    def handle_endtag(self, tag):
        if tag in ('p', 'div'):
            self.parts.append('\n\n')

    def handle_data(self, data):
        # Genius places formatting newlines after <br>; the breaks above own them.
        self.parts.append(data.replace('\n', ''))

def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

def main():
    from mutagen.mp3 import MP3
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--cover', type=Path, required=True)
    parser.add_argument('--snapshot', type=Path, required=True)
    args = parser.parse_args()
    source = json.loads(args.snapshot.read_text(encoding='utf-8'))
    assert len(source) == 25 and [t['trackNumber'] for t in source] == list(range(1, 26))
    # Validate everything before modifying the catalog.
    assert args.cover.is_file()
    durations = [round(MP3(args.source / name).info.length, 3) for name in SOURCE_FILES]
    assert all(t['lyricsHtml'].strip() and t['title'] for t in source)
    audio_dir = ROOT / 'assets/audio/pharmacy-3'
    audio_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(args.cover, ROOT / 'assets/covers/pharmacy-3.jpg')
    tracks = json.loads((ROOT / 'data/tracks.json').read_text(encoding='utf-8'))
    tracks = [t for t in tracks if t['albumId'] != 'pharmacy-3']
    mapping = []
    for t, name, duration in zip(source, SOURCE_FILES, durations):
        tid = f"p3-{t['trackNumber']:02}"
        dest = f"assets/audio/pharmacy-3/{tid}-{t['slug']}.mp3"
        shutil.copy2(args.source / name, ROOT / dest)
        lyrics = LyricsText()
        lyrics.feed(t['lyricsHtml'])
        text = re.sub(r'\n{3,}', '\n\n', ''.join(lyrics.parts)).strip() + '\n'
        (ROOT / f'data/lyrics/{tid}.txt').write_text(text, encoding='utf-8')
        tracks.append(dict(id=tid, albumId='pharmacy-3', title=t['title'],
                           artist=t['artist'], producer=t['producer'], feat=t['feat'],
                           duration=duration, src=dest, cover='assets/covers/pharmacy-3.jpg',
                           lyrics=f'data/lyrics/{tid}.txt', downloadable=True,
                           trackNumber=t['trackNumber'], geniusUrl=t['url'],
                           geniusId=t['geniusId'], writers=t['writers']))
        mapping.append(dict(id=tid, source=name, destination=dest, geniusUrl=t['url']))
    albums = json.loads((ROOT / 'data/albums.json').read_text(encoding='utf-8'))
    albums = [a for a in albums if a['id'] != 'pharmacy-3']
    for a in albums:
        a['subtitle'] = a['subtitle'].replace('часть дилогии', 'глава Pharmacy')
        a['description'] = a.get('description', '').replace('часть дилогии', 'глава Pharmacy')
    albums.append(dict(id='pharmacy-3', title='Pharmacy III: They are definitely nearby.',
                       shortTitle='Pharmacy III', subtitle='Третья глава Pharmacy · релиз 12.12.2026',
                       artist=source[0]['artist'], year=2026, releaseDate='2026-12-12',
                       cover='assets/covers/pharmacy-3.jpg', accent='#c56f7d',
                       trackIds=[f'p3-{n:02}' for n in range(1, 26)],
                       description='Третья глава мрачной вселенной Pharmacy. 25 треков о психологическом давлении, внутренних демонах и пограничных состояниях. При участии scaredise! и Saintvee.',
                       about='Они определённо рядом. Новая глава истории Pharmacy: тяжёлый звук, внутренние демоны и границы сознания.',
                       geniusUrl='https://genius.com/albums/Lxstensxul/Pharmacy-iii-they-are-definitely-nearby'))
    write_json(ROOT / 'data/albums.json', albums)
    write_json(ROOT / 'data/tracks.json', tracks)
    write_json(ROOT / 'tools/pharmacy-3-audio-map.json', mapping)
    # Store provenance without requiring any runtime connection to Genius.
    write_json(ROOT / 'data/pharmacy-3-source.json', dict(
        source=albums[-1]['geniusUrl'], retrievedAt='2026-12-08',
        note='Titles, artists, producers, guests, order and lyrics from individual Genius pages. Audio filenames are not a metadata source.',
        tracks=[{k: v for k, v in t.items() if k != 'lyricsHtml'} for t in source]))
    print(f'Imported 25 tracks, {sum(durations)/60:.1f} minutes; catalog: {len(tracks)} tracks')

if __name__ == '__main__':
    main()
