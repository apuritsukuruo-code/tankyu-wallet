'use strict';

const guideDataTransfer = 'Safari版のデータが引き継がれない場合は、Safari版の「設定 → データ管理」でJSONを書き出し、ホーム画面から開いたアプリで読み込めます。';
const guideShareIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 8H5v13h14V8h-3M12 15V2m-4 4 4-4 4 4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const guideBellIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6 2 7H4c0-1 2-2 2-7Zm4 10a2 2 0 0 0 4 0" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const guideAppIcon = '<img class="guide-app-icon" src="./assets/icons/wallet-180.png" width="44" height="44" alt="">';

function guideScene(markup, classes = '') {
  // 画面例は装飾。操作内容は各ステップの本文で伝える。
  return '<div class="guide-scene ' + classes + '" aria-hidden="true">' + markup + '</div>';
}

function guideHighlight(text, classes = '') {
  return '<span class="guide-target ' + classes + '">' + text + '</span>';
}

function guideExample(step, instruction, markup) {
  return '<li><h4>' + step + '</h4>' + guideScene(markup, 'guide-feedback-scene') +
    '<p>' + instruction + '</p></li>';
}

function renderFeedbackGuide(container) {
  const available = Boolean(getFeedbackUrl());
  const formLabel = available ? guideHighlight('Googleフォームを開く ↗') : '<span class="guide-muted">フォームは準備中</span>';
  const formExample = available
    ? '<div class="guide-scene-bar">ご意見・改善提案</div>' +
      '<div class="guide-scene-row">ご意見・要望など</div><div class="guide-scene-field">ここに入力</div>' + guideHighlight('送信')
    : '<div class="guide-scene-bar">ご意見・改善提案</div><div class="guide-scene-row">フォームの公開をお待ちください</div>';
  container.innerHTML = `
    <p>追加してほしい機能、使ってみた感想、改善してほしい点、不具合などがありましたら、ぜひ開発者にお知らせください。</p>
    <p>いただいたご意見は、今後の開発の参考にします。</p>
    <h4>送信できる内容</h4>
    <ul class="guide-topic-list">
      <li>新しい機能の要望</li><li>既存機能の改善要望</li>
      <li>デザインや操作性についての意見</li><li>不具合・バグの報告</li>
      <li>Visual Walletを使ってみた感想</li><li>その他の意見・提案</li>
    </ul>
    ${available ? '' : '<p role="status">ご意見フォームは準備中です。公開後に送信できます。</p>'}
    <h4>意見・要望の送り方</h4>
    <ol class="guide-feedback-steps">
      ${guideExample('STEP 1', '画面上部の「設定」を押す。', '<div class="guide-scene-nav"><span>ホーム</span><span>振り返り</span>' + guideHighlight('設定') + '</div>')}
      ${guideExample('STEP 2', '「その他」の「ご意見・改善提案」を探す。', '<div class="guide-scene-bar">その他</div><div class="guide-scene-row">デモを試す</div>' + guideHighlight('ご意見・改善提案'))}
      ${guideExample('STEP 3', available ? '「Googleフォームを開く」を押す。' : '公開後に表示される「Googleフォームを開く」を押す。', '<div class="guide-scene-bar">ご意見・改善提案</div>' + formLabel)}
      ${guideExample('STEP 4', 'フォームに意見・要望などを入力し、送信する。', formExample)}
    </ol>
    <p>送信は任意です。個人情報や詳しい支出履歴を入力する必要はありません。</p>`;
}

function walletInstallSteps() {
  if (!walletAppleMobile()) {
    return [
      ['ブラウザのメニューを開く', 'Chromeなどの対応ブラウザで、画面上部または下部のメニューを開きます。インストール画面を開くボタンが表示されている場合は、ここからも進めます。',
        guideScene('<div class="guide-scene-nav"><span>Visual Wallet</span>' + guideHighlight('⋮') + '</div><div class="guide-scene-skeleton"></div>'), true],
      ['アプリをインストールする', '「アプリをインストール」または「ホーム画面に追加」を選び、端末の確認画面で追加します。名称や位置はブラウザによって異なります。',
        guideScene('<div class="guide-scene-bar">ブラウザのメニュー</div><div class="guide-scene-row">新しいタブ</div>' + guideHighlight('＋ アプリをインストール') + '<div class="guide-scene-row">設定</div>')],
      ['Visual Walletを起動する', '追加したVisual Walletを端末から開きます。追加機能が見つからない場合は、通常のブラウザから引き続き利用できます。',
        guideHomeScene()],
    ];
  }

  const tablet = /iPad/.test(navigator.userAgent) || navigator.platform === 'MacIntel';
  const toolbar = '<div class="guide-scene-nav"><span aria-hidden="true">‹</span><span class="guide-scene-address">apuritsukuruo-code.github.io</span>' + guideHighlight(guideShareIcon, 'guide-share-icon') + '</div>';
  const screen = '<div class="guide-scene-skeleton"><strong>Visual Wallet</strong><span></span><span></span></div>';
  return [
    ['共有マークを押す', (tablet ? 'iPadではSafariの上部のツールバーにあることが多い' : 'iPhoneではSafariの下部にあることが多い') +
      '共有マークを押します。位置はSafariのレイアウトによって変わります。使っているブラウザで追加できない場合は、ページのURLをコピーしてSafariで開いてください。',
      guideScene(tablet ? toolbar + screen : screen + toolbar)],
    ['「ホーム画面に追加」を選ぶ', '共有メニューの一覧から「ホーム画面に追加」を選びます。',
      guideScene('<div class="guide-scene-bar">共有</div><div class="guide-scene-row">リンクをコピー</div>' + guideHighlight('⊞ ホーム画面に追加') + '<div class="guide-scene-row">プリント</div>')],
    ['見つからない場合', '共有メニューを下へスクロールし、「表示を増やす」「その他」などの項目があれば開きます。表示された一覧から「ホーム画面に追加」を探します。',
      guideScene('<div class="guide-scene-bar">共有メニュー</div><div class="guide-scene-row">リンクをコピー</div>' + guideHighlight('⋯ 表示を増やす') + '<div class="guide-scene-arrow">↓</div>' + guideHighlight('⊞ ホーム画面に追加'))],
    ['「追加」を押す', '「Webアプリとして開く」が表示される場合はオンにして、確認画面の右上の「追加」を押します。',
      guideScene('<div class="guide-scene-nav"><span>キャンセル</span><strong>ホーム画面に追加</strong>' + guideHighlight('追加') + '</div>' +
        '<div class="guide-scene-app-row">' + guideAppIcon + '<span>Visual Wallet</span></div><div class="guide-scene-row">Webアプリとして開く <span class="guide-switch">オン</span></div>')],
    ['ホーム画面から起動する', 'ホーム画面でVisual Walletのアイコンを押します。ホーム画面から開くと、振り返り通知の設定に進めます。',
      guideHomeScene()],
  ];
}

function guideHomeScene() {
  return guideScene('<div class="guide-scene-bar">ホーム画面</div><div class="guide-scene-home">' +
    '<span class="guide-placeholder"></span>' + guideHighlight(guideAppIcon + '<small>Visual Wallet</small>', 'guide-icon-target') +
    '<span class="guide-placeholder"></span></div>');
}

// The short tour uses the same device-specific scenes as the full guide.
function installSummary() {
  const apple = walletAppleMobile();
  const steps = walletInstallSteps();
  return steps[0][2] + (apple ? `
    <ol class="tour-instructions">
      <li>Safariの共有マークをタップ</li>
      <li>「ホーム画面に追加」を選択</li>
      <li>見つからないときは「表示を増やす」を確認</li>
      <li>右上の「追加」をタップ</li>
    </ol>` : steps[1][2] + `
    <ol class="tour-instructions">
      <li>ブラウザのメニューを開く</li>
      <li>「アプリをインストール」または「ホーム画面に追加」を選択</li>
      <li>追加を確認してアイコンから起動</li>
    </ol>`);
}

function feedbackSummary() {
  return guideScene(
    '<div class="guide-scene-nav"><span>ホーム</span><span>振り返り</span>' + guideHighlight('設定') +
    '</div><div class="guide-scene-arrow">↓ スクロール</div><div class="guide-scene-bar">ご意見・改善提案</div>' +
    guideHighlight('Googleフォームを開く ↗')
  ) + `<p>ホームの「設定」から「ご意見・改善提案」までスクロール。「Googleフォームを開く」を押し、内容を入力して送信します。</p>
    <details><summary>送信できる内容</summary>追加してほしい機能、使いにくいところ、デザインの改善案、不具合の報告、その他の感想や意見</details>`;
}
