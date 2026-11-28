import collect
import setup_db


def test_extract_page_id_from_notion_link():
    link = "https://www.notion.so/My-Page-0123456789abcdef0123456789abcdef?pvs=4"
    assert setup_db.extract_page_id(link) == "01234567-89ab-cdef-0123-456789abcdef"


def test_extract_page_id_from_dashed_id():
    assert setup_db.extract_page_id("01234567-89ab-cdef-0123-456789abcdef").startswith("01234567-")


def test_categories_match_db_schema():
    # collect.py 的分類白名單必須與建庫時的選項完全一致，否則回寫會失敗
    schema_options = [o["name"] for o in setup_db.DB_SCHEMA["分類"]["select"]["options"]]
    assert collect.VALID_CATEGORIES == schema_options


def test_plain_text_join():
    assert collect._plain([{"plain_text": "收"}, {"plain_text": "藏"}]) == "收藏"


def test_extract_page_id_title_ending_with_hex_letter():
    # 標題結尾是 a-f 字母時（如 Page、Cafe），不能被誤併進 ID
    link = "https://www.notion.so/Cafe-fedcba9876543210fedcba9876543210"
    assert setup_db.extract_page_id(link) == "fedcba98-7654-3210-fedc-ba9876543210"


def test_social_domains_are_never_fetched(monkeypatch):
    # 社群網域直接跳過，不能發出任何請求
    def boom(*a, **k):
        raise AssertionError("不應該發出請求")

    monkeypatch.setattr(collect.requests, "get", boom)
    for url in ["https://www.threads.com/share/x", "https://threads.net/@a/post/1",
                "https://www.instagram.com/p/1", "https://m.facebook.com/a"]:
        assert "fetch_skipped" in collect.fetch_page_meta(url)


def test_parse_cloud_meta():
    meta = collect._parse_cloud_meta("page_title: A: B\nog_description: 描述")
    assert meta == {"source": "cloud", "page_title": "A: B", "og_description": "描述"}
    assert collect._parse_cloud_meta("抓取失敗：HTTP 429")["fetch_error"] == "抓取失敗：HTTP 429"


def test_db_schema_has_page_info_field():
    assert setup_db.DB_SCHEMA["網頁資訊"] == {"rich_text": {}}
