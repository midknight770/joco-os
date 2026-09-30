"""Unit tests for the Slack field-report parser (regex + fuzzy station match)."""
from app.services.parser import FieldMessageParser


def test_exact_alias_matches_station():
    assert FieldMessageParser.match_station("at 71st")[0] == 133
    assert FieldMessageParser.match_station("e102")[0] == 298
    assert FieldMessageParser.match_station("albany")[0] == 21400
    assert FieldMessageParser.match_station("w46")[0] == 760
    assert FieldMessageParser.match_station("e30")[0] == 21385


def test_long_phrase_matches_station():
    assert FieldMessageParser.match_station("icon pkg w 71 st broadway west e")[0] == 133
    assert FieldMessageParser.match_station("metro pkg w 46 st 6th ave 5th ave")[0] == 760


def test_punctuation_and_case_are_normalized():
    assert FieldMessageParser.match_station("At the W-71st!!!")[0] == 133
    assert FieldMessageParser.match_station("E. 102 ST")[0] == 298


def test_unknown_station_falls_back_to_default():
    station_id, raw_name = FieldMessageParser.match_station("somewhere unrecognizable")
    assert station_id == 133
    assert "Default" in raw_name


def test_fuzzy_near_miss_matches_station():
    assert FieldMessageParser.match_station("131")[0] == 21400


def test_parse_text_extracts_counts_and_flags():
    ast = FieldMessageParser.parse_text(
        "3 deployed, 2 external, 1 sos cleared, 4 collected. cleaned"
    )
    assert ast.functional_deployed == 3
    assert ast.service_external == 2
    assert ast.sos_cleared == 1
    assert ast.collected == 4
    assert ast.station_cleaned is True


def test_parse_text_alternate_phrases():
    ast = FieldMessageParser.parse_text("5 functional ready, 2 broken, 3 fixed, 6 picked up")
    assert ast.functional_deployed == 5
    assert ast.service_external == 2
    assert ast.sos_cleared == 3
    assert ast.collected == 6


def test_parse_text_defaults_when_nothing_reported():
    ast = FieldMessageParser.parse_text("all good at w 46 st")
    assert ast.station_id == 760
    assert ast.functional_deployed == 0
    assert ast.service_external == 0
    assert ast.sos_cleared == 0
    assert ast.collected == 0
    assert ast.station_cleaned is False
    assert ast.photo_url is None
    assert ast.confidence_score == 0.99


def test_parse_text_carries_photo_url():
    ast = FieldMessageParser.parse_text("2 deployed", photo_url="https://img/x.jpg")
    assert ast.photo_url == "https://img/x.jpg"


async def test_parse_text_async_matches_sync():
    sync = FieldMessageParser.parse_text("2 deployed at 71st")
    asynced = await FieldMessageParser.parse_text_async("2 deployed at 71st")
    assert asynced.model_dump() == sync.model_dump()
