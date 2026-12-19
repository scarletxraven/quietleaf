import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({command})=>{
  const base=command==='serve'?'/':'/quietleaf/';
  return {
    base,
    plugins:[
      react(),
      VitePWA({
        registerType:'prompt',
        devOptions:{enabled:true},
        manifest:{
          name:'Quietleaf Reading App',
          short_name:'Quietleaf',
          description:'Your private offline reading library',
          theme_color:'#f7f6f2',
          background_color:'#f7f6f2',
          display:'standalone',
          start_url:base,
          scope:base,
          icons:[
            {src:`${base}icon-192.png`,sizes:'192x192',type:'image/png',purpose:'any maskable'},
            {src:`${base}icon-512.png`,sizes:'512x512',type:'image/png',purpose:'any maskable'},
            {src:`${base}icon.svg`,sizes:'any',type:'image/svg+xml'}
          ]
        },
        workbox:{
          clientsClaim:true,
          globPatterns:['**/*.{js,css,html,ico,png,svg,woff,woff2,mjs}'],
          navigateFallbackDenylist:[/^\/api\//],
          runtimeCaching:[{
            urlPattern:({request,sameOrigin,url})=>sameOrigin&&(
              ['script','style','worker','font'].includes(request.destination)||url.pathname.endsWith('.mjs')
            ),
            handler:'CacheFirst',
            options:{
              cacheName:'quietleaf-static-resources',
              expiration:{maxEntries:250,maxAgeSeconds:30*24*60*60}
            }
          }]
        }
      })
    ],
    server:{port:5173}
  };
});
