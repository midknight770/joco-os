import re
import difflib
from typing import Optional, Dict, Tuple
from app.schemas import FieldReportAST

class FieldMessageParser:
    STATION_REGISTRY: Dict[str, int] = {
        "icon pkg w 71 st broadway west e": 133,
        "w 71 st": 133,
        "71st": 133,
        "w71": 133,
        "icon 71": 133,

        "icon pkg e 102 st 1st ave 2nd ave": 298,
        "e 102 st": 298,
        "102nd": 298,
        "e102": 298,
        "icon 102": 298,

        "joco e 131 st park ave lexington ave": 21400,
        "e 131 st": 21400,
        "131st": 21400,
        "e131": 21400,
        "albany st": 21400,
        "albany": 21400,

        "metro pkg w 46 st 6th ave 5th ave": 760,
        "w 46 st": 760,
        "46th": 760,
        "w46": 760,

        "enterprise pkg e 30 st 3rd ave 2nd ave": 21385,
        "e 30 st": 21385,
        "30th": 21385,
        "e30": 21385,
    }

    @classmethod
    def match_station(cls, text: str) -> Tuple[int, str]:
        clean_text = re.sub(r'[^\w\s]', ' ', text.lower())
        for alias, station_id in cls.STATION_REGISTRY.items():
            if re.search(rf"\b{re.escape(alias)}\b", clean_text):
                return station_id, alias

        words = clean_text.split()
        for i in range(len(words)):
            for j in range(i + 1, min(i + 5, len(words) + 1)):
                phrase = " ".join(words[i:j])
                matches = difflib.get_close_matches(phrase, cls.STATION_REGISTRY.keys(), n=1, cutoff=0.70)
                if matches:
                    matched = matches[0]
                    return cls.STATION_REGISTRY[matched], matched

        return 133, "W 71 St (Default)"

    @classmethod
    def parse_text(cls, text: str, photo_url: Optional[str] = None) -> FieldReportAST:
        station_id, raw_name = cls.match_station(text)

        deployed = 0
        ext = 0
        sos = 0
        collected = 0

        dep_match = re.search(r"(\d+)\s*(bikes?\s*)?(deployed|func|functional|ready|rdy|added)", text, re.IGNORECASE)
        if dep_match:
            deployed = int(dep_match.group(1))

        ext_match = re.search(r"(\d+)\s*(to\s*)?(service\s*ext|ext|external|warehouse|broken)", text, re.IGNORECASE)
        if ext_match:
            ext = int(ext_match.group(1))

        sos_match = re.search(r"(\d+)\s*(sos(\s*cleared)?|fixed|cleared)", text, re.IGNORECASE)
        if sos_match:
            sos = int(sos_match.group(1))

        coll_match = re.search(r"(\d+)\s*(collected|coll|took|picked\s*up|in\s*van)", text, re.IGNORECASE)
        if coll_match:
            collected = int(coll_match.group(1))

        cleaned = bool(re.search(r"clean(ed)?", text, re.IGNORECASE))

        return FieldReportAST(
            station_id=station_id,
            station_name_raw=raw_name,
            functional_deployed=deployed,
            service_external=ext,
            sos_cleared=sos,
            collected=collected,
            station_cleaned=cleaned,
            photo_url=photo_url,
            confidence_score=0.99
        )

    @classmethod
    async def parse_text_async(cls, text: str, photo_url: Optional[str] = None) -> FieldReportAST:
        """Async interface required by FastAPI."""
        return cls.parse_text(text, photo_url)