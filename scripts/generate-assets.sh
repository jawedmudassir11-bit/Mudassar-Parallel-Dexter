#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ASSETS_DIR="$ROOT_DIR/assets"
BUILD_DIR="$ROOT_DIR/build"
mkdir -p "$ASSETS_DIR" "$BUILD_DIR"

osascript -l JavaScript <<JXA_EOF
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
ObjC.import("Foundation");

function rgba(r, g, b, a) {
  return $.NSColor.colorWithSRGBRedGreenBlueAlpha(r / 255, g / 255, b / 255, a);
}

function nsColors(list) {
  var arr = $.NSMutableArray.alloc.init;
  for (var i = 0; i < list.length; i++) arr.addObject(list[i]);
  return arr;
}

function drawSquirclePath(x, y, w, h, r) {
  return $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(x, y, w, h), r, r);
}

function drawSlantedPill(cx1, cy1, cx2, cy2, radius) {
  var dx = cx2 - cx1, dy = cy2 - cy1;
  var len = Math.hypot(dx, dy);
  var ux = dx / len, uy = dy / len;
  var nx = -uy * radius, ny = ux * radius;
  var p = $.NSBezierPath.bezierPath;
  p.moveToPoint($.NSMakePoint(cx1 + nx, cy1 + ny));
  p.lineToPoint($.NSMakePoint(cx2 + nx, cy2 + ny));
  var ang1 = Math.atan2(ny, nx) * 180 / Math.PI;
  p.appendBezierPathWithArcWithCenterRadiusStartAngleEndAngleClockwise(
    $.NSMakePoint(cx2, cy2), radius, ang1, ang1 - 180, true
  );
  p.lineToPoint($.NSMakePoint(cx1 - nx, cy1 - ny));
  p.appendBezierPathWithArcWithCenterRadiusStartAngleEndAngleClockwise(
    $.NSMakePoint(cx1, cy1), radius, ang1 - 180, ang1, true
  );
  p.closePath;
  return p;
}

function drawLogoInRect(s, includeSquircle, monochrome) {
  var pad = s * 0.09765;
  var box = s - pad * 2;
  var radius = box * 0.225;

  if (includeSquircle) {
    $.NSGraphicsContext.saveGraphicsState;
    var sh = $.NSShadow.alloc.init;
    sh.setShadowOffset($.NSMakeSize(0, -s * 0.015));
    sh.setShadowBlurRadius(s * 0.030);
    sh.setShadowColor(rgba(0, 0, 0, 0.22));
    sh.set;
    var outerPath = drawSquirclePath(pad, pad, box, box, radius);
    rgba(232, 234, 240, 1.0).setFill;
    outerPath.fill;
    $.NSGraphicsContext.restoreGraphicsState;

    $.NSGraphicsContext.saveGraphicsState;
    outerPath.addClip;
    var bgGrad = $.NSGradient.alloc.initWithColors(
      nsColors([rgba(255,255,255,1), rgba(246,247,250,1), rgba(226,229,235,1), rgba(212,216,224,1)])
    );
    bgGrad.drawInRectAngle(outerPath.bounds, -90);

    var rimPath = drawSquirclePath(pad + s * 0.004, pad + s * 0.004, box - s * 0.008, box - s * 0.008, radius - s * 0.003);
    rgba(255, 255, 255, 0.85).setStroke;
    rimPath.setLineWidth(s * 0.006);
    rimPath.stroke;
    $.NSGraphicsContext.restoreGraphicsState;

    rgba(170, 175, 185, 0.55).setStroke;
    outerPath.setLineWidth(s * 0.003);
    outerPath.stroke;
  }

  var barR = s * 0.064;
  var botY = s * 0.355;
  var topY = s * 0.655;
  var slantDX = s * 0.205;

  var bx1 = s * 0.310, by1 = botY;
  var bx2 = bx1 + slantDX, by2 = topY;
  var bluePill = drawSlantedPill(bx1, by1, bx2, by2, barR);

  var shiftX = s * 0.192;
  var rx1 = bx1 + shiftX, ry1 = botY;
  var rx2 = bx2 + shiftX, ry2 = topY;
  var redMidPill = drawSlantedPill(rx1, ry1, rx2, ry2, barR);

  var dx = rx2 - rx1, dy = ry2 - ry1;
  var len = Math.hypot(dx, dy);
  var nx = (dy / len), ny = -(dx / len);
  var gap = s * 0.020;
  var rightCenterX = s * 0.692;
  var rightOuterX = rightCenterX + barR;
  var rightInnerX = rightCenterX - barR;

  var lx0 = rx1 + nx * (barR + gap);
  var ly0 = ry1 + ny * (barR + gap);
  var slope = dy / dx;
  var bendY = ly0 + slope * (rightInnerX - lx0);
  var fillet = s * 0.014;
  var diagStartX = rightInnerX + fillet;
  var diagStartY = ly0 + slope * (diagStartX - lx0);

  var rightLeg = $.NSBezierPath.bezierPath;
  rightLeg.moveToPoint($.NSMakePoint(rightInnerX, botY));
  rightLeg.lineToPoint($.NSMakePoint(rightInnerX, bendY - fillet));
  rightLeg.curveToPointControlPoint1ControlPoint2(
    $.NSMakePoint(diagStartX, diagStartY),
    $.NSMakePoint(rightInnerX, bendY),
    $.NSMakePoint(rightInnerX + fillet * 0.45, bendY + fillet * 0.45 * slope)
  );
  var topTipR = s * 0.011;
  var diagEndX = rightOuterX - topTipR * 1.1;
  var diagAtTip = ly0 + slope * (diagEndX - lx0);
  rightLeg.lineToPoint($.NSMakePoint(diagEndX, diagAtTip));
  rightLeg.curveToPointControlPoint1ControlPoint2(
    $.NSMakePoint(rightOuterX, diagAtTip - s * 0.012),
    $.NSMakePoint(rightOuterX - s * 0.002, diagAtTip + s * 0.004),
    $.NSMakePoint(rightOuterX, diagAtTip - s * 0.002)
  );
  rightLeg.lineToPoint($.NSMakePoint(rightOuterX, botY));
  rightLeg.appendBezierPathWithArcWithCenterRadiusStartAngleEndAngleClockwise(
    $.NSMakePoint(rightCenterX, botY), barR, 0, -180, true
  );
  rightLeg.closePath;

  if (monochrome) {
    $.NSColor.blackColor.setFill;
    bluePill.fill;
    redMidPill.fill;
    rightLeg.fill;
    return;
  }

  $.NSGraphicsContext.saveGraphicsState;
  bluePill.addClip;
  var blueGrad = $.NSGradient.alloc.initWithStartingColorEndingColor(rgba(22, 128, 255, 1), rgba(0, 72, 245, 1));
  blueGrad.drawInRectAngle(bluePill.bounds, -90);
  $.NSGraphicsContext.restoreGraphicsState;

  $.NSGraphicsContext.saveGraphicsState;
  redMidPill.addClip;
  var redGrad1 = $.NSGradient.alloc.initWithStartingColorEndingColor(rgba(255, 22, 34, 1), rgba(218, 0, 22, 1));
  redGrad1.drawInRectAngle(redMidPill.bounds, -90);
  $.NSGraphicsContext.restoreGraphicsState;

  $.NSGraphicsContext.saveGraphicsState;
  rightLeg.addClip;
  var redGrad2 = $.NSGradient.alloc.initWithStartingColorEndingColor(rgba(242, 8, 24, 1), rgba(195, 0, 18, 1));
  redGrad2.drawInRectAngle(rightLeg.bounds, -90);
  $.NSGraphicsContext.restoreGraphicsState;
}

function savePNG(size, includeSquircle, monochrome, outPath) {
  var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, size, size, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );
  var ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext(ctx);
  $.NSColor.clearColor.setFill;
  $.NSRectFill($.NSMakeRect(0, 0, size, size));
  drawLogoInRect(size, includeSquircle, monochrome);
  $.NSGraphicsContext.restoreGraphicsState;
  var data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  data.writeToFileAtomically(outPath, true);
}

var assetsDir = "$ASSETS_DIR";
var buildDir = "$BUILD_DIR";

savePNG(1024, true, false, assetsDir + "/icon.png");
savePNG(512, true, false, assetsDir + "/icon-512.png");

function saveTrayPNG(size, outPath) {
  var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, size, size, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );
  var ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext(ctx);
  $.NSColor.clearColor.setFill;
  $.NSRectFill($.NSMakeRect(0, 0, size, size));
  var xf = $.NSAffineTransform.transform;
  var sc = 1.45;
  xf.translateXByYBy(-size * (sc - 1) * 0.5, -size * (sc - 1) * 0.5);
  xf.scaleBy(sc);
  xf.concat;
  drawLogoInRect(size, false, true);
  $.NSGraphicsContext.restoreGraphicsState;
  var data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  data.writeToFileAtomically(outPath, true);
}

saveTrayPNG(18, assetsDir + "/trayTemplate.png");
saveTrayPNG(36, assetsDir + "/trayTemplate@2x.png");

function makeAttrs(font, color) {
  var d = $.NSMutableDictionary.alloc.init;
  d.setObjectForKey(font, $.NSFontAttributeName);
  d.setObjectForKey(color, $.NSForegroundColorAttributeName);
  return d;
}

function saveDmgBg(w, h, outPath) {
  var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, w, h, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );
  var ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext(ctx);

  var bgGrad = $.NSGradient.alloc.initWithColors(
    nsColors([rgba(20, 23, 32, 1), rgba(28, 30, 38, 1), rgba(16, 18, 25, 1)])
  );
  bgGrad.drawInRectAngle($.NSMakeRect(0, 0, w, h), -45);

  var glow = $.NSGradient.alloc.initWithStartingColorEndingColor(rgba(10, 132, 255, 0.14), rgba(10, 132, 255, 0.0));
  glow.drawInRectRelativeCenterPosition($.NSMakeRect(0, 0, w, h), $.NSMakePoint(0.0, 0.15));

  var titleAttrs = makeAttrs($.NSFont.systemFontOfSizeWeight(26, $.NSFontWeightBold), rgba(245, 247, 252, 0.96));
  var title = $.NSString.stringWithString("HyperDesk");
  var tSize = title.sizeWithAttributes(titleAttrs);
  title.drawAtPointWithAttributes($.NSMakePoint((w - tSize.width) / 2, h - 82), titleAttrs);

  var subAttrs = makeAttrs($.NSFont.systemFontOfSizeWeight(13, $.NSFontWeightRegular), rgba(185, 195, 215, 0.78));
  var sub = $.NSString.stringWithString("Drag the app icon into the Applications folder to install");
  var sSize = sub.sizeWithAttributes(subAttrs);
  sub.drawAtPointWithAttributes($.NSMakePoint((w - sSize.width) / 2, h - 108), subAttrs);

  var arrowAttrs = makeAttrs($.NSFont.systemFontOfSizeWeight(12.5, $.NSFontWeightMedium), rgba(64, 156, 255, 0.95));
  var arrowTxt = $.NSString.stringWithString("Drag to Install");
  var aSize = arrowTxt.sizeWithAttributes(arrowAttrs);
  arrowTxt.drawAtPointWithAttributes($.NSMakePoint((w - aSize.width) / 2, h * 0.50 + 20), arrowAttrs);

  var arrowPath = $.NSBezierPath.bezierPath;
  var ay = h * 0.48;
  var ax1 = w * 0.5 - 52;
  var ax2 = w * 0.5 + 52;
  arrowPath.moveToPoint($.NSMakePoint(ax1, ay));
  arrowPath.lineToPoint($.NSMakePoint(ax2, ay));
  arrowPath.moveToPoint($.NSMakePoint(ax2 - 11, ay + 9));
  arrowPath.lineToPoint($.NSMakePoint(ax2, ay));
  arrowPath.lineToPoint($.NSMakePoint(ax2 - 11, ay - 9));
  rgba(10, 132, 255, 0.92).setStroke;
  arrowPath.setLineWidth(3.0);
  arrowPath.setLineCapStyle($.NSLineCapStyleRound);
  arrowPath.setLineJoinStyle($.NSLineJoinStyleRound);
  arrowPath.stroke;

  var footAttrs = makeAttrs($.NSFont.systemFontOfSizeWeight(11, $.NSFontWeightRegular), rgba(160, 170, 190, 0.72));
  var foot = $.NSString.stringWithString("100% Free & Open Source  •  Intel & Apple Silicon macOS  •  Powered by QEMU + Apple HVF");
  var fSize = foot.sizeWithAttributes(footAttrs);
  foot.drawAtPointWithAttributes($.NSMakePoint((w - fSize.width) / 2, 28), footAttrs);

  $.NSGraphicsContext.restoreGraphicsState;
  var data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  data.writeToFileAtomically(outPath, true);
}

saveDmgBg(680, 440, buildDir + "/dmg-background.png");
"GENERATED_OK";
JXA_EOF

ICONSET="$ASSETS_DIR/icon.iconset"
rm -rf "$ICONSET"
mkdir -p "$ICONSET"
sips -z 16 16     "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_16x16.png" >/dev/null
sips -z 32 32     "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_16x16@2x.png" >/dev/null
sips -z 32 32     "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_32x32.png" >/dev/null
sips -z 64 64     "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_32x32@2x.png" >/dev/null
sips -z 128 128   "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_128x128.png" >/dev/null
sips -z 256 256   "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_128x128@2x.png" >/dev/null
sips -z 256 256   "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_256x256.png" >/dev/null
sips -z 512 512   "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_256x256@2x.png" >/dev/null
sips -z 512 512   "$ASSETS_DIR/icon.png" --out "$ICONSET/icon_512x512.png" >/dev/null
cp "$ASSETS_DIR/icon.png" "$ICONSET/icon_512x512@2x.png"
/usr/bin/iconutil -c icns "$ICONSET" -o "$ASSETS_DIR/icon.icns"
rm -rf "$ICONSET"
ls -lh "$ASSETS_DIR" "$BUILD_DIR"
