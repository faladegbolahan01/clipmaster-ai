"""Subject tracking for reframing. Finds faces with OpenCV YuNet, picks the subject
(the one whose mouth area is moving, else the largest) and writes a smoothed crop path.
usage: track.py video start duration crop_fraction model"""
import sys, json
import cv2
import numpy as np

path, start, duration, frac, model = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
FPS = 5
cap = cv2.VideoCapture(path)
detector = cv2.FaceDetectorYN.create(model, "", (320, 320), 0.7)
cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
native = cap.get(cv2.CAP_PROP_FPS) or 30
step = max(1, round(native / FPS))

samples, prev_gray, prev_hist, index = [], None, None, 0
while index < duration * native:
    if not cap.grab():
        break
    if index % step == 0:
        ok, img = cap.retrieve()
        if not ok:
            break
        h, w = img.shape[:2]
        scale = min(1.0, 640 / w)
        small = cv2.resize(img, (int(w * scale), int(h * scale)))
        sh, sw = small.shape[:2]
        detector.setInputSize((sw, sh))
        _, faces = detector.detect(small)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        hist = cv2.calcHist([gray], [0], None, [32], [0, 256])
        cv2.normalize(hist, hist)
        cut = prev_hist is not None and cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CORREL) < 0.6
        found = []
        for f in (faces if faces is not None else []):
            x, y, fw, fh = f[:4]
            if fw < sw * 0.025:
                continue
            motion = 0.0
            if prev_gray is not None and not cut:
                y0, y1 = int(max(0, y + fh * 0.62)), int(min(sh, y + fh))
                x0, x1 = int(max(0, x)), int(min(sw, x + fw))
                if y1 > y0 and x1 > x0:
                    motion = float(np.mean(cv2.absdiff(gray[y0:y1, x0:x1], prev_gray[y0:y1, x0:x1])))
            found.append({"cx": float((x + fw / 2) / sw), "w": float(fw / sw), "motion": motion})
        samples.append({"t": index / native, "faces": found, "cut": cut})
        prev_gray, prev_hist = gray, hist
    index += 1

with_faces = sum(1 for s in samples if s["faces"])
if not samples or with_faces < len(samples) * 0.2:
    print(json.dumps({"mode": "fit", "reason": "no consistent face found", "faces": with_faces, "samples": len(samples)}))
    sys.exit()

raw, current, challenger, streak = [], None, None, 0
for s in samples:
    if s["cut"]:
        current, streak = None, 0
    faces = s["faces"]
    if not faces:
        raw.append((s["t"], current, s["cut"]))
        continue
    left = min(f["cx"] - f["w"] / 2 for f in faces)
    right = max(f["cx"] + f["w"] / 2 for f in faces)
    if right - left <= frac * 0.9:  # everyone fits: keep them all in frame
        current = (left + right) / 2
    else:
        best = max(faces, key=lambda f: f["w"] * (1 + min(f["motion"], 30) / 6))
        if current is None:
            current = best["cx"]
        else:
            near = min(faces, key=lambda f: abs(f["cx"] - current))
            if abs(near["cx"] - best["cx"]) < 0.08 or abs(near["cx"] - current) > 0.2:
                current, streak = best["cx"], 0
            else:  # switch speaker only after ~1 second, to avoid ping-pong
                streak = streak + 1 if challenger is not None and abs(challenger - best["cx"]) < 0.08 else 1
                challenger = best["cx"]
                if streak >= FPS:
                    current, streak = best["cx"], 0
                else:
                    current = near["cx"]
    raw.append((s["t"], current, s["cut"]))

first = next(c for _, c, _ in raw if c is not None)
points, x, last = [], None, first
for t, c, cut in raw:
    target = c if c is not None else last
    last = target
    if x is None or cut or abs(target - x) > 0.25:
        x = target                      # jump on cuts and speaker changes
    elif abs(target - x) > 0.025:       # dead zone removes jitter
        x += (target - x) * 0.35
    points.append([round(t, 3), round(min(max(x, frac / 2), 1 - frac / 2), 4)])
print(json.dumps({"mode": "track", "points": points, "faces": with_faces, "samples": len(samples)}))
