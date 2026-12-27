"""Windows 한글 및 PowerPoint 문서 엔진으로 실제 한 쪽/슬라이드 렌더링."""
from pathlib import Path
import subprocess
import tempfile

import win32com.client
from PIL import Image


def render(folder):
    names = ('seoul', 'san', 'bars')
    hwp = win32com.client.DispatchEx('HWPFrame.HwpObject')
    try:
        for name in names:
            path = folder / (name + '.hwpx')
            if not hwp.Open(str(path), 'HWPX', ''):
                raise RuntimeError('한글 열기 실패 ' + name)
            try:
                if hwp.PageCount != 1:
                    raise RuntimeError('한글 쪽 수 ' + name)
                target = folder / (name + '-hwp.png')
                if not hwp.CreatePageImage(str(target), 0, 150, 24, 'png'):
                    raise RuntimeError('한글 렌더링 실패 ' + name)
            finally:
                hwp.XHwpDocuments.Active_XHwpDocument.Close(False)
    finally:
        hwp.Quit()

    ppt = win32com.client.DispatchEx('PowerPoint.Application')
    for name in names:
        doc = ppt.Presentations.Open(str(folder / (name + '.pptx')), True, False, False)
        try:
            if doc.Slides.Count != 1 or doc.Slides.Item(1).Shapes.Count != 2:
                raise RuntimeError('슬라이드 또는 묶음 수 ' + name)
            slide = doc.Slides.Item(1)
            if slide.Shapes.Item(2).GroupItems.Count < 2:
                raise RuntimeError('편집 도형 누락 ' + name)
            slide.Export(str(folder / (name + '-ppt.png')), 'PNG',
                         round(doc.PageSetup.SlideWidth * 150 / 72),
                         round(doc.PageSetup.SlideHeight * 150 / 72))
        finally:
            doc.Close()

def check_pixels(folder):
    # 150 dpi. 긴 가로 구간만 세어 글자 가장자리의 안티앨리어싱을 제외한다.
    from collections import Counter
    import re
    for app in ('hwp', 'ppt'):
        for name in ('seoul', 'san', 'bars'):
            path = folder / (name + '-' + app + '.png')
            if not path.exists():
                path = path.with_suffix('.bmp')
            with Image.open(path) as img:
                gray = img.convert('L')
                width = gray.width
                pixels = gray.tobytes()
            rows = [pixels[i:i + width] for i in range(0, len(pixels), width)]
            runs = [(m.start(), y, m.end() - m.start()) for y, row in enumerate(rows)
                    for m in re.finditer(b'@{8,}', row)]  # #404040
            area = sum(w for x, y, w in runs)
            if name == 'bars':
                bars = Counter(x for x, y, w in runs if 130 <= w <= 150)
                heights = [bars[x] for x in sorted(bars)]
                if len(heights) != 2 or abs(heights[0] - 118) > 4 or abs(heights[1] - 236) > 4:
                    raise RuntimeError(f'{app} 막대 높이 {heights}')
                print(app, name, 'heights', heights)
            else:
                # 고정 예제 중구와 산마리노 내부의 진한 면적과 위치. 여백·글꼴 차이 허용.
                x0, y0, lo, hi = {
                    ('seoul', 'hwp'): (390, 438, 1200, 1950),
                    ('seoul', 'ppt'): (330, 385, 1200, 1950),
                    ('san', 'hwp'): (465, 342, 550, 950),
                    ('san', 'ppt'): (405, 290, 550, 950),
                }[name, app]
                target = sum(w for x, y, w in runs if abs(x + w/2 - x0) < 55 and abs(y - y0) < 45)
                if not (lo <= target <= hi and target >= area * .9):
                    raise RuntimeError(f'{app} {name} 영역 누락·이동·가림 {target}/{area}')
                print(app, name, 'dark pixels', target)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='geo-native-') as tmp:
        folder = Path(tmp).resolve()
        subprocess.run(['node', '--input-type=module', '-e',
                        "import {saveSamples} from './tests/output-samples.js'; await saveSamples(process.argv[1])", str(folder)],
                       cwd=Path(__file__).resolve().parents[1], check=True)
        render(folder)
        check_pixels(folder)
