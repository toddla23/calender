-- 공공데이터포털(한국천문연구원 특일 정보)에서 받은 공휴일 (F20, D-027).
-- 어떤 연도의 행이 하나라도 있으면 그 연도는 내장 JSON 대신 이 표를 쓴다.
-- 같은 날 공휴일이 둘일 수 있어서(예: 2028-10-03 개천절·추석) 기본키는 (date, name).
CREATE TABLE api_holidays (
  date        DATE         NOT NULL,
  name        VARCHAR(100) NOT NULL,
  fetched_at  DATETIME(3)  NOT NULL,
  PRIMARY KEY (date, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
