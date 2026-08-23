(()=>{var e={};e.id=8641,e.ids=[8641],e.modules={2507:(e,r,E)=>{"use strict";E.d(r,{Z:()=>o,z:()=>n});var s=E(34386),t=E(29730),T=E(44999);let a="https://rhvkbsirflnzqelzfhzm.supabase.co",i=process.env.SUPABASE_SERVICE_ROLE_KEY;async function n(){let e=await (0,T.UL)();return(0,s.createServerClient)(a,"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJodmtic2lyZmxuenFlbHpmaHptIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzE5MjExOTksImV4cCI6MjA4NzQ5NzE5OX0.sLy5dSQhKwoprRQIv4svrASczXFWlhuKSkIVkxBz4nU",{cookies:{getAll:()=>e.getAll(),setAll(r){try{r.forEach(({name:r,value:E,options:s})=>e.set(r,E,s))}catch{}}}})}function o(){return(0,t.UU)(a,i,{auth:{autoRefreshToken:!1,persistSession:!1}})}},3295:e=>{"use strict";e.exports=require("next/dist/server/app-render/after-task-async-storage.external.js")},10846:e=>{"use strict";e.exports=require("next/dist/compiled/next-server/app-page.runtime.prod.js")},16329:(e,r,E)=>{"use strict";E.r(r),E.d(r,{patchFetch:()=>L,routeModule:()=>u,serverHooks:()=>d,workAsyncStorage:()=>A,workUnitAsyncStorage:()=>U});var s={};E.r(s),E.d(s,{POST:()=>o});var t=E(96559),T=E(48088),a=E(37719),i=E(32190),n=E(2507);async function o(){try{let e=(0,n.Z)(),r=[`CREATE TABLE IF NOT EXISTS projects (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                color TEXT DEFAULT '#6366f1',
                icon TEXT DEFAULT '🔬',
                created_at TIMESTAMPTZ DEFAULT now(),
                updated_at TIMESTAMPTZ DEFAULT now()
            )`,`CREATE TABLE IF NOT EXISTS sessions (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
                title TEXT DEFAULT 'Research Session',
                summary TEXT DEFAULT '',
                open_questions JSONB DEFAULT '[]',
                resolved_questions JSONB DEFAULT '[]',
                message_count INT DEFAULT 0,
                created_at TIMESTAMPTZ DEFAULT now(),
                ended_at TIMESTAMPTZ
            )`,`CREATE TABLE IF NOT EXISTS user_profiles (
                id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
                full_name TEXT DEFAULT '',
                avatar_url TEXT DEFAULT '',
                research_domain TEXT DEFAULT '',
                preferences JSONB DEFAULT '{}',
                created_at TIMESTAMPTZ DEFAULT now(),
                updated_at TIMESTAMPTZ DEFAULT now()
            )`,`CREATE TABLE IF NOT EXISTS research_servers (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                name TEXT NOT NULL,
                description TEXT DEFAULT '',
                icon TEXT DEFAULT '🔬',
                owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
                invite_code TEXT UNIQUE NOT NULL,
                is_public BOOLEAN DEFAULT FALSE,
                members_count INT DEFAULT 1,
                created_at TIMESTAMPTZ DEFAULT now(),
                updated_at TIMESTAMPTZ DEFAULT now()
            )`,`CREATE TABLE IF NOT EXISTS server_members (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                server_id UUID NOT NULL REFERENCES research_servers(id) ON DELETE CASCADE,
                user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
                role TEXT DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
                joined_at TIMESTAMPTZ DEFAULT now(),
                UNIQUE (server_id, user_id)
            )`,`CREATE TABLE IF NOT EXISTS server_messages (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                server_id UUID NOT NULL REFERENCES research_servers(id) ON DELETE CASCADE,
                user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
                user_name TEXT NOT NULL DEFAULT 'Researcher',
                role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'ai')),
                content TEXT NOT NULL,
                created_at TIMESTAMPTZ DEFAULT now()
            )`],E=[];for(let s of r){let{error:r}=await e.rpc("exec_sql",{sql:s});r&&E.push(r.message)}if(E.length>0)return i.NextResponse.json({success:!1,errors:E},{status:500});return i.NextResponse.json({success:!0,message:"All tables created successfully"})}catch(e){return i.NextResponse.json({error:e instanceof Error?e.message:String(e)},{status:500})}}let u=new t.AppRouteRouteModule({definition:{kind:T.RouteKind.APP_ROUTE,page:"/api/setup/route",pathname:"/api/setup",filename:"route",bundlePath:"app/api/setup/route"},resolvedPagePath:"C:\\Users\\SUJAL PATEL\\Desktop\\Claribb\\src\\app\\api\\setup\\route.ts",nextConfigOutput:"",userland:s}),{workAsyncStorage:A,workUnitAsyncStorage:U,serverHooks:d}=u;function L(){return(0,a.patchFetch)({workAsyncStorage:A,workUnitAsyncStorage:U})}},29294:e=>{"use strict";e.exports=require("next/dist/server/app-render/work-async-storage.external.js")},44870:e=>{"use strict";e.exports=require("next/dist/compiled/next-server/app-route.runtime.prod.js")},63033:e=>{"use strict";e.exports=require("next/dist/server/app-render/work-unit-async-storage.external.js")},78335:()=>{},96487:()=>{}};var r=require("../../../webpack-runtime.js");r.C(e);var E=e=>r(r.s=e),s=r.X(0,[4447,580,9730,3410],()=>E(16329));module.exports=s})();