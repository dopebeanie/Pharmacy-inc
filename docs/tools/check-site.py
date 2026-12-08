#!/usr/bin/env python3
"""Browser regression checks. Start serve.py first; requires pip install playwright.

Uses an isolated headless Edge profile on Windows; otherwise Playwright Chromium.
No account/profile data is accessed. Screenshots go to --screenshots if requested.
"""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--url', default='http://localhost:8000')
parser.add_argument('--screenshots', type=Path)
args = parser.parse_args()

with sync_playwright() as pw:
    edge = Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
    browser = pw.chromium.launch(headless=True, executable_path=str(edge) if edge.exists() else None)
    context = browser.new_context(viewport={'width': 1440, 'height': 1000}, reduced_motion='reduce')
    page = context.new_page()
    errors, failures = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('response', lambda r: failures.append(f'{r.status} {r.url}') if r.status >= 400 and args.url in r.url else None)
    page.goto(args.url)
    page.wait_for_selector('.track[data-track="p3-01"]')
    page.evaluate('document.fonts.ready')
    assert page.locator('.album-card').count() == 3
    assert page.locator('.track').count() == 25
    assert page.locator('#npTitle').inner_text() == 'Designer Style (Intro)'
    assert page.evaluate('document.querySelector("audio").paused')
    page.locator('.release [data-play-album]').click()
    page.wait_for_function('!document.querySelector("audio").paused && document.querySelector("audio").currentTime > 0')
    page.locator('#btnNext').click()
    page.wait_for_function('document.querySelector("audio").getAttribute("data-tid") === "p3-02" && document.querySelector("audio").readyState >= 1')
    page.locator('#seek').evaluate('(el) => { el.value = 500; el.dispatchEvent(new Event("input", {bubbles:true})); el.dispatchEvent(new Event("change", {bubbles:true})); }')
    page.wait_for_function('document.querySelector("audio").currentTime > 30')
    page.locator('#btnPlay').click()
    assert page.evaluate('document.querySelector("audio").paused')
    page.reload()
    page.wait_for_function('document.querySelector("audio")?.currentTime > 30')
    assert page.evaluate('document.querySelector("audio").paused'), 'reload must not autoplay'
    assert 'pharmacy-3' in page.evaluate('document.querySelector("audio").currentSrc')
    page.locator('#search').fill('scaredise')
    assert page.locator('.track').count() == 1
    assert page.locator('.track').get_attribute('data-track') == 'p3-14'
    page.locator('#searchClear').click()
    page.locator('#search').fill('eightaugust')
    assert page.locator('.track').count() == 25
    page.locator('#searchClear').click()
    page.locator('#sortToggle').click()
    page.locator('[data-sort-value="long"]').click()
    assert page.locator('.track').first.get_attribute('data-track') == 'p3-25'
    page.locator('#sortToggle').click()
    page.locator('[data-sort-value="order"]').click()
    page.locator('[data-track="p3-14"] [data-act="favorite"]').click()
    page.locator('#favoritesFilter').click()
    assert page.locator('.track').count() == 1
    assert page.locator('.track').get_attribute('data-track') == 'p3-14'
    page.reload()
    page.wait_for_selector('.track')
    assert page.locator('#favoriteCount').inner_text() == '1'
    page.locator('[data-track="p3-01"] [data-act="lyrics"]').click()
    page.wait_for_selector('#lyricsBody .lyr-line')
    assert 'To many bitches' in page.locator('#lyricsBody').inner_text()
    assert 'eightaugust' in page.locator('#lyricsCredits').inner_text()
    assert 'genius.com/Lxstensxul-designer-style-intro-lyrics' in page.locator('#lyricsSource a').get_attribute('href')
    page.keyboard.press('Escape')
    assert not page.locator('#lyricsPanel').evaluate('(el) => el.open')
    for _ in range(2):
        page.locator('[data-track="p3-14"] [data-act="queue"]').click()
    page.locator('#btnQueue').click()
    assert page.locator('[data-remove-queue]').count() == 2
    page.locator('[data-remove-queue="1"]').click()
    assert page.locator('[data-remove-queue]').count() == 1
    page.keyboard.press('Escape')
    with page.expect_download() as info:
        page.locator('[data-track="p3-01"] [data-act="download"]').click()
    assert info.value.suggested_filename.endswith('.mp3')
    page.locator('[data-filter="pharmacy-1"]').click()
    assert page.locator('.track').count() == 20
    page.locator('[data-filter="pharmacy-2"]').click()
    assert page.locator('.track').count() == 30
    page.locator('[data-filter="all"]').click()
    assert page.locator('.track').count() == 75
    page.locator('[data-filter="pharmacy-3"]').click()
    page.locator('.release__cover').click()
    assert page.locator('#lightbox').evaluate('(el) => el.open')
    page.keyboard.press('Escape')
    assert not page.locator('#lightbox').evaluate('(el) => el.open')
    # Check every audio file from the added album can be decoded by the browser.
    tracks = page.evaluate('async () => (await (await fetch("data/tracks.json")).json()).filter(t => t.albumId === "pharmacy-3")')
    for track in tracks:
        result = page.evaluate('''async (track) => {
          const audio = new Audio(); audio.preload = 'metadata'; audio.src = track.src;
          const result = await new Promise(resolve => { audio.onloadedmetadata = () => resolve({duration:audio.duration}); audio.onerror = () => resolve({error:audio.error.code}); });
          audio.removeAttribute('src'); audio.load(); return result;
        }''', track)
        assert 'duration' in result and abs(result['duration'] - track['duration']) < .2, (track['id'], result)
    viewports = []
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    for width in [320, 390, 768, 1440]:
        page.set_viewport_size({'width': width, 'height': 900})
        page.evaluate('window.scrollTo({top:0,behavior:"instant"})')
        sizes = page.evaluate('({viewport:innerWidth,content:document.documentElement.scrollWidth})')
        assert sizes['content'] <= sizes['viewport'], (width, sizes)
        assert page.locator('#btnRepeat').is_visible()
        assert page.locator('#btnShuffle').is_visible()
        if args.screenshots:
            page.screenshot(path=str(args.screenshots / f'pharmacy-{width}.png'), full_page=True)
        viewports.append(width)
    assert not errors, errors
    assert not failures, failures
    print(json.dumps({'result': 'PASS', 'albums': 3, 'tracks': 75, 'decodedNewTracks': 25,
                      'checks': ['play/pause', 'next', 'seek', 'position restoration', 'no autoplay',
                                 'producer/guest search', 'sort', 'favorites persistence', 'lyrics/credits',
                                 'queue duplicates/removal', 'download', 'album filters', 'cover dialog'],
                      'viewportWidths': viewports, 'pageErrors': errors, 'failedLocalRequests': failures}, indent=2))
    context.close()
    browser.close()
