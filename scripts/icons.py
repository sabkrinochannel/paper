# Draws the Paper icon (same design as web/icons/icon.svg) at 1024px and downsizes.
import sys
from PIL import Image, ImageDraw
S=1024; k=S/512
im=Image.new('RGBA',(S,S),(0,0,0,0)); d=ImageDraw.Draw(im)
d.rounded_rectangle([0,0,S-1,S-1],radius=int(112*k),fill='#16233a')
d.polygon([(136*k,72*k),(312*k,72*k),(396*k,156*k),(396*k,440*k),(136*k,440*k)],fill='#f6f1e7')
d.polygon([(312*k,72*k),(312*k,156*k),(396*k,156*k)],fill='#cfc4ad')
for y,x2 in [(228,348),(288,348),(348,284)]:
    d.line([(184*k,y*k),(x2*k,y*k)],fill='#16233a',width=int(26*k))
    for x in (184,x2): d.ellipse([(x-13)*k,(y-13)*k,(x+13)*k,(y+13)*k],fill='#16233a')
d.ellipse([(356-62)*k,(380-62)*k,(356+62)*k,(380+62)*k],fill='#0f7c74')
d.line([(328*k,380*k),(348*k,400*k),(386*k,360*k)],fill='white',width=int(20*k),joint='curve')
out=sys.argv[1]
for s in [16,32,48,128,192,256,512]:
    im.resize((s,s),Image.LANCZOS).save(f'{out}/icon-{s}.png')
im.resize((256,256),Image.LANCZOS).save(f'{out}/icon.ico',sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
