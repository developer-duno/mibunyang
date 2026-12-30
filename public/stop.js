// 분양 알림 그만 받기 화면 — 문자 속 주소 /stop/<신청 번호>-<서명> (vercel.json 이 stop.html 로 보낸다, 그집얼마 세션578).
// 여는 것만으로는 아무것도 지우지 않는다(문자 앱의 미리보기 로봇이 주소를 먼저 열어 본다) — 단추를 눌러야 DELETE 를 부른다.
// CSP script-src 'self' 라 인라인이 아닌 외부 파일이다.
(function () {
  var CALL = "문자를 받은 날부터 14일 안이면 무료 전화 080-500-4233으로도 거부하실 수 있습니다.";
  var title = document.getElementById("title");
  var text = document.getElementById("text");
  var receipt = document.getElementById("receipt");
  var btn = document.getElementById("stopBtn");
  var match = /^\/stop\/(\d{1,18}-[0-9a-f]{32})\/?$/.exec(window.location.pathname);

  function show(titleText, bodyText, keepButton) {
    title.textContent = titleText;
    text.textContent = bodyText;
    btn.hidden = !keepButton;
    btn.disabled = false;
    btn.textContent = "그만 받기";
  }

  function showBadLink() {
    show("주소가 올바르지 않습니다", "문자에 적힌 주소를 끝까지 그대로 열어 주세요. " + CALL, false);
  }

  function showFailed() {
    show("알림을 끄지 못했습니다", "지워졌는지 확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요. " + CALL, true);
  }

  if (!match) {
    showBadLink();
    return;
  }

  btn.addEventListener("click", function () {
    btn.disabled = true;
    btn.textContent = "지우는 중입니다";
    fetch("/api/subscribers", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: match[1] }),
    })
      .then(function (res) { return res.json(); })
      .then(function (json) {
        if (json.ok) {
          var date = new Date(json.processed_at).toLocaleDateString("ko-KR", {
            timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric",
          });
          show("알림을 껐습니다", "저장된 번호를 지웠습니다. 다시 받고 싶으시면 분양 예정 화면에서 새로 신청해 주세요.", false);
          receipt.textContent = "미분양아파트 광고성 정보 수신 거부 · " + date + " 처리";
          receipt.hidden = false;
        } else if (json.code === "gone") {
          show("이미 지워진 신청입니다", "이 신청의 번호는 저장되어 있지 않습니다. 그 뒤에 새로 신청하셨다면 가장 최근에 받은 문자의 주소를 열어 주세요.", false);
        } else if (json.code === "bad_link") {
          showBadLink();
        } else {
          showFailed();
        }
      })
      .catch(showFailed)
      .then(function () { title.focus(); });
  });
})();
