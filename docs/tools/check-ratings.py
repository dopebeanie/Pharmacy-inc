#!/usr/bin/env python3
"""Browser checks for local and mocked shared review flows. Start serve.py first."""
import argparse
import json
from pathlib import Path
from uuid import UUID
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--url", default="http://localhost:8000")
BASE_URL = parser.parse_args().url
ROOT = Path(__file__).resolve().parents[1]
TRACKS = json.loads((ROOT / "data" / "tracks.json").read_text(encoding="utf-8"))
PHARMACY_3 = [track["id"] for track in TRACKS if track["albumId"] == "pharmacy-3"]

with sync_playwright() as pw:
    edge = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    browser = pw.chromium.launch(headless=True, executable_path=str(edge) if edge.exists() else None)

    # First-time visitors can rate immediately, including without any playback.
    context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/assets/js/supabase-config.js*", lambda route: route.fulfill(
        status=200,
        content_type="application/javascript",
        body="export const SUPABASE_URL=''; export const SUPABASE_ANON_KEY='';",
    ))
    page.goto(BASE_URL)
    page.wait_for_selector(".album-card")
    assert page.evaluate("localStorage.getItem('pharmacy-inc-listened-v1')") is None
    for album_id in ["pharmacy-1", "pharmacy-2", "pharmacy-3"]:
        page.locator(f'.album-card__rate[data-rate-album="{album_id}"]').click()
        assert page.locator("#ratingPanel").evaluate("element => element.open"), album_id
        assert page.locator('#ratingSteps [aria-current="step"]').inner_text().endswith("О вас")
        page.keyboard.press("Escape")

    # A single track can be rated while audio keeps playing, without inventing an album review.
    page.locator('.track[data-track="p3-14"] [data-act="play"]').first.click()
    page.wait_for_function("document.querySelector('audio').currentTime > 0 && !document.querySelector('audio').paused")
    assert page.locator("#npProducer").inner_text() == "prod by eightaugust"
    page.locator('.track[data-track="p3-14"] [data-act="rate"]').click()
    assert page.locator("#trackRatingPanel").evaluate("element => element.open")
    assert page.locator("#trackRatingCriteria .rating-track-card").count() == 1
    assert page.locator("#trackRatingCriteria .feat-person").count() == 2
    started_at = page.locator("audio").evaluate("audio => audio.currentTime")
    page.wait_for_function("time => document.querySelector('audio').currentTime > time + .25", arg=started_at)
    page.locator("#trackRatingSave").click()
    assert page.locator("#trackRatingPanel").evaluate("element => element.open")
    page.locator("#trackRatingUser").fill("track_listener")
    page.locator('#trackRatingCriteria [data-rating-value="p3-14.text"]').fill("0")
    page.locator('#trackRatingCriteria [data-rating-value="p3-14.parts.1"]').fill("10")
    for width in [320, 390, 768, 1440]:
        page.set_viewport_size({"width": width, "height": 844})
        assert page.locator("#trackRatingBody").evaluate("element => element.scrollWidth <= element.clientWidth + 1"), width
        assert page.locator("#trackRatingSave").evaluate("element => element.getBoundingClientRect().bottom <= innerHeight"), width
    page.set_viewport_size({"width": 390, "height": 844})
    page.locator("#trackRatingSave").click()
    track_saved = page.evaluate('JSON.parse(localStorage.getItem("pharmacy-inc-ratings-v1"))[0]')
    assert track_saved["album"] == {} and track_saved["top"] == [] and track_saved["best"] == ""
    assert list(track_saved["tracks"]) == ["p3-14"]
    assert track_saved["tracks"]["p3-14"]["text"] == 0
    assert track_saved["tracks"]["p3-14"]["parts"][1] == 10
    assert page.locator('.track[data-track="p3-14"] .track__rating').inner_text() == "4.0"
    assert "нет оценок" in page.locator('.album-card__score').nth(2).inner_text()
    page.locator('.track[data-track="p3-14"] .track__rating').click()
    assert "track_listener" in page.locator("#ratingsBoardBody").inner_text()
    assert "NaN" not in page.locator("#ratingsBoardBody").inner_text()
    assert "4.0/10" in page.locator("#ratingsBoardSummary").inner_text()
    page.keyboard.press("Escape")
    page.reload()
    page.wait_for_selector(".album-card")
    page.locator('.track[data-track="p3-14"] [data-act="rate"]').click()
    assert page.locator('#trackRatingCriteria [data-rating-value="p3-14.text"]').input_value() == "0"
    assert page.locator("#trackRatingUser").input_value() == "track_listener"
    page.keyboard.press("Escape")
    page.locator('.release__review[data-rate-album="pharmacy-3"]').click()
    assert page.locator("#ratingPanel").evaluate("element => element.open")
    for width in [320, 390, 768, 1440]:
        page.set_viewport_size({"width": width, "height": 844})
        size = page.locator("#ratingPanel").evaluate("""element => {
          const rect = element.getBoundingClientRect();
          const footer = element.querySelector('.rating-foot').getBoundingClientRect();
          return {width:rect.width,height:rect.height,left:rect.left,right:rect.right,
                  scroll:element.scrollWidth,client:element.clientWidth,footerBottom:footer.bottom};
        }""")
        assert size["width"] >= width * .9, (width, size)
        assert size["height"] >= 844 * .9, (width, size)
        assert size["left"] >= 0 and size["right"] <= width, (width, size)
        assert size["scroll"] <= size["client"] + 1, (width, size)
        assert size["footerBottom"] <= 845, (width, size)
    page.set_viewport_size({"width": 390, "height": 844})
    page.locator("#ratingUser").fill("local_listener")
    page.locator("#ratingNext").click()
    page.locator('#ratingBody [data-rating-value="album.overall"]').fill("0")
    page.locator("#ratingNext").click()
    assert page.locator("#ratingBody .rating-track-card").count() == 25
    assert page.locator('#ratingSteps [aria-current="step"]').inner_text().endswith("Треки")
    assert page.locator(".feat-rating__grid .feat-person").count() >= 2
    assert page.locator('#ratingBody [data-rating-value="p3-14.text"]').input_value() == "0"
    for width in [320, 390, 768, 1440]:
        page.set_viewport_size({"width": width, "height": 844})
        assert page.locator("#ratingBody").evaluate("element => element.scrollWidth <= element.clientWidth + 1"), width
    page.set_viewport_size({"width": 390, "height": 844})
    page.locator('#ratingBody [data-rating-value="p3-14.parts.1"]').fill("9")
    page.locator("#ratingNext").click()
    for track_id in PHARMACY_3[:5]:
        page.locator(f'[data-top-track="{track_id}"]').click()
    page.locator("#ratingNext").click()
    page.locator('[data-best-track="p3-14"]').click()
    page.locator("#ratingNext").click()
    saved = page.evaluate('JSON.parse(localStorage.getItem("pharmacy-inc-ratings-v1"))[0]')
    assert saved["user"] == "local_listener"
    assert saved["album"]["overall"] == 0
    assert saved["tracks"]["p3-14"]["parts"][1] == 9
    assert saved["top"] == PHARMACY_3[:5]
    assert saved["best"] == "p3-14"
    assert "0.0" in page.locator('.album-card__rating').nth(2).inner_text()

    page.locator('.album-card__reviews[data-open-ratings="pharmacy-3"]').click()
    assert page.locator("#ratingsBoard").evaluate("element => element.open")
    assert "local_listener" in page.locator("#ratingsBoardBody").inner_text()
    page.locator(".review-track-list summary").click()
    assert "scaredise!" in page.locator("#ratingsBoardBody").inner_text()
    for width in [320, 390, 768, 1440]:
        page.set_viewport_size({"width": width, "height": 844})
        size = page.evaluate("({viewport: innerWidth, content: document.documentElement.scrollWidth})")
        assert size["content"] <= size["viewport"], (width, size)
    page.keyboard.press("Escape")
    page.locator('.track[data-track="p3-14"] [data-act="rate"]').click()
    page.locator('#trackRatingCriteria [data-rating-value="p3-14.sound"]').fill("10")
    page.locator("#trackRatingSave").click()
    edited = page.evaluate('JSON.parse(localStorage.getItem("pharmacy-inc-ratings-v1"))[0]')
    assert edited["album"] == saved["album"] and edited["top"] == saved["top"] and edited["best"] == saved["best"]
    assert edited["tracks"]["p3-01"] == saved["tracks"]["p3-01"]
    assert edited["tracks"]["p3-14"]["sound"] == 10
    page.locator('[data-filter="pharmacy-2"]').click()
    page.locator('.track[data-track="p2-26"] [data-act="play"]').first.click()
    assert page.locator("#npProducer").is_hidden()
    context.close()

    # Mock Supabase to verify loading shared votes and publishing a new one.
    context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = context.new_page()
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.route("**/assets/js/supabase-config.js*", lambda route: route.fulfill(
        status=200,
        content_type="application/javascript",
        body="export const SUPABASE_URL='https://ratings.test'; export const SUPABASE_ANON_KEY='public-test-key';",
    ))

    shared_vote = {
        "album_id": "pharmacy-3",
        "voter_id": "11111111-1111-4111-8111-111111111111",
        "nickname": "community_listener",
        "album_scores": {"overall": 8, "visual": 7, "titles": 9},
        "track_scores": {"p3-14": {"text": 8, "meaning": 8, "beat": 8, "mix": 8, "sound": 8, "parts": [8, 9]}},
        "top_tracks": PHARMACY_3[:5],
        "best_track": "p3-14",
        "updated_at": "2026-12-09T12:00:00Z",
    }
    posted = []
    received_secrets = []

    def mock_supabase(route):
        request = route.request
        cors = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "apikey, authorization, content-type, prefer, x-client-info",
        }
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=cors)
        elif request.method == "GET":
            route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps([shared_vote]))
        elif request.method == "POST":
            posted.append(json.loads(request.post_data)["p_rating"])
            received_secrets.append(request.headers.get("x-client-info", ""))
            route.fulfill(status=201, headers=cors, body="")
        else:
            route.fulfill(status=405, body="")

    page.route("https://ratings.test/rest/v1/**", mock_supabase)
    page.goto(BASE_URL)
    page.wait_for_selector(".album-card")
    assert "8.0" in page.locator('.album-card__rating').nth(2).inner_text()
    page.locator('.album-card__reviews[data-open-ratings="pharmacy-3"]').click()
    assert "community_listener" in page.locator("#ratingsBoardBody").inner_text()
    page.keyboard.press("Escape")
    page.locator('.album-card__rate[data-rate-album="pharmacy-3"]').click()
    page.locator("#ratingUser").fill("new_community_listener")
    page.locator("#ratingNext").click()
    page.locator("#ratingNext").click()
    page.locator("#ratingNext").click()
    for track_id in PHARMACY_3[:5]:
        page.locator(f'[data-top-track="{track_id}"]').click()
    page.locator("#ratingNext").click()
    page.locator('[data-best-track="p3-14"]').click()
    page.locator("#ratingNext").click()
    page.wait_for_function("document.querySelector('#toasts')?.innerText.includes('Оценка опубликована')")
    assert len(posted) == 1
    assert posted[0]["nickname"] == "new_community_listener"
    assert posted[0]["album_id"] == "pharmacy-3"
    assert UUID(posted[0]["voter_id"]).version == 4
    assert len(posted[0]["top_tracks"]) == 5
    assert len(posted[0]["edit_secret"]) >= 64
    assert received_secrets[0] == posted[0]["edit_secret"]
    context.close()

    # Publishing still works when storage writes fail and randomUUID is unavailable.
    context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = context.new_page()
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.add_init_script("""
      Object.defineProperty(crypto, 'randomUUID', {value: undefined});
      Storage.prototype.setItem = () => { throw new DOMException('Storage is full', 'QuotaExceededError'); };
    """)
    page.route("**/assets/js/supabase-config.js*", lambda route: route.fulfill(
        status=200,
        content_type="application/javascript",
        body="export const SUPABASE_URL='https://ratings.test'; export const SUPABASE_ANON_KEY='public-test-key';",
    ))
    page.route("https://ratings.test/rest/v1/**", mock_supabase)
    page.goto(BASE_URL)
    page.wait_for_selector(".album-card")
    page.locator('.album-card__rate[data-rate-album="pharmacy-3"]').click()
    page.locator("#ratingUser").fill("session_listener")
    for _ in range(3):
        page.locator("#ratingNext").click()
    for track_id in PHARMACY_3[:5]:
        page.locator(f'[data-top-track="{track_id}"]').click()
    page.locator("#ratingNext").click()
    page.locator('[data-best-track="p3-14"]').click()
    page.locator("#ratingNext").click()
    page.wait_for_function("document.querySelector('#toasts')?.innerText.includes('Оценка опубликована')")
    assert len(posted) == 2
    assert posted[1]["nickname"] == "session_listener"
    assert UUID(posted[1]["voter_id"]).version == 4
    assert len(posted[1]["edit_secret"]) >= 64
    assert received_secrets[1] == posted[1]["edit_secret"]
    assert not errors + page_errors, errors + page_errors
    context.close()

    # Track-only publication uses sparse scores and survives a fresh browser read.
    context = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce")
    page = context.new_page()
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.route("**/assets/js/supabase-config.js*", lambda route: route.fulfill(
        status=200, content_type="application/javascript",
        body="export const SUPABASE_URL='https://ratings.test'; export const SUPABASE_ANON_KEY='public-test-key';",
    ))
    track_votes = []

    def mock_track_ratings(route):
        request = route.request
        cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Headers": "apikey, authorization, content-type, prefer, x-client-info"}
        if request.method == "OPTIONS":
            route.fulfill(status=204, headers=cors)
        elif request.method == "GET":
            route.fulfill(status=200, headers=cors, content_type="application/json", body=json.dumps([shared_vote] + track_votes))
        else:
            vote = json.loads(request.post_data)["p_rating"]
            assert vote["album_scores"] == {} and vote["top_tracks"] == [] and vote["best_track"] == ""
            assert request.headers["x-client-info"] == vote["edit_secret"]
            assert len(vote["track_scores"]) == 1
            track_votes.append({key: value for key, value in vote.items() if key != "edit_secret"})
            track_votes[-1]["updated_at"] = "2026-12-09T12:00:00Z"
            route.fulfill(status=204, headers=cors)

    page.route("https://ratings.test/rest/v1/**", mock_track_ratings)
    page.goto(BASE_URL)
    page.wait_for_selector(".album-card")
    page.locator('.track[data-track="p3-14"] [data-act="rate"]').click()
    page.locator("#trackRatingUser").fill("single_track_listener")
    for criterion in ["text", "meaning", "beat", "mix", "sound"]:
        page.locator(f'#trackRatingCriteria [data-rating-value="p3-14.{criterion}"]').fill("0")
    page.locator("#trackRatingSave").click()
    page.wait_for_function("document.querySelector('#toasts')?.innerText.includes('Оценка трека опубликована')")
    assert len(track_votes) == 1
    assert "8.0" in page.locator('.album-card__score').nth(2).inner_text()
    fresh = browser.new_context(viewport={"width": 390, "height": 844})
    fresh_page = fresh.new_page()
    fresh_page.route("**/assets/js/supabase-config.js*", lambda route: route.fulfill(
        status=200, content_type="application/javascript",
        body="export const SUPABASE_URL='https://ratings.test'; export const SUPABASE_ANON_KEY='public-test-key';",
    ))
    fresh_page.route("https://ratings.test/rest/v1/**", mock_track_ratings)
    fresh_page.goto(BASE_URL)
    fresh_page.wait_for_selector(".album-card")
    assert fresh_page.locator('.track[data-track="p3-14"] .track__rating').inner_text() == "4.0"
    fresh_page.locator('.track[data-track="p3-14"] .track__rating').click()
    assert "single_track_listener" in fresh_page.locator("#ratingsBoardBody").inner_text()
    assert "8.0" in fresh_page.locator('.album-card__score').nth(2).inner_text()
    fresh.close()
    assert not page_errors, page_errors

    print(json.dumps({
        "result": "PASS",
        "checks": ["track rating during playback", "track rating persistence and album prefill", "editing track preserves album review", "producer in player and reset", "track-only public scores", "rating without listening", "large dialog and visible footer", "local rating save", "feat-part scores", "top five", "best track", "community board", "Supabase read", "Supabase publish", "storage-write failure and UUID fallback"],
        "viewportWidths": [320, 390, 768, 1440],
        "pageErrors": errors + page_errors,
    }, indent=2))
    context.close()
    browser.close()
