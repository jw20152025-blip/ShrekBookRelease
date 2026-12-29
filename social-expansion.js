const crypto = require("crypto");

module.exports = function registerSocialExpansion(app, supabase) {
  const signedIn = (req, res, next) => {
    const id = req.session?.user?.id || req.session?.userId;
    if (!id) return res.status(401).json({ error: "Please log in first." });
    req.socialUserId = id;
    next();
  };
  const fail = (res, error, message) => {
    console.error("[SOCIAL EXPANSION]", error);
    return res.status(500).json({ error: message });
  };
  const clean = (value, max = 4000) => String(value ?? "").trim().slice(0, max);
  const blocked = async (a, b) => {
    const { data, error } = await supabase.from("shrek_user_blocks").select("blocker_id")
      .or("and(blocker_id.eq." + a + ",blocked_id.eq." + b + "),and(blocker_id.eq." + b + ",blocked_id.eq." + a + ")").limit(1);
    if (error) throw error;
    return !!data?.length;
  };

  // Following and a simple followed-first feed.
  app.get("/api/social/following", signedIn, async (req,res) => {
    try {
      const { data, error } = await supabase.from("user_follows").select("followed_id,created_at")
        .eq("follower_id",req.socialUserId).order("created_at",{ascending:false});
      if(error) throw error; res.json({following:data||[]});
    } catch(e){ fail(res,e,"Could not load following."); }
  });
  app.post("/api/social/follow/:userId", signedIn, async(req,res)=>{
    const target=clean(req.params.userId,80); if(target===req.socialUserId) return res.status(400).json({error:"You cannot follow yourself."});
    try {
      const {data:profile,error:pe}=await supabase.from("profiles").select("id").eq("id",target).maybeSingle();
      if(pe) throw pe; if(!profile) return res.status(404).json({error:"User not found."});
      const {error}=await supabase.from("user_follows").upsert({follower_id:req.socialUserId,followed_id:target},{onConflict:"follower_id,followed_id"});
      if(error) throw error; res.json({success:true,following:true});
    } catch(e){fail(res,e,"Could not follow user.");}
  });
  app.delete("/api/social/follow/:userId", signedIn, async(req,res)=>{
    try { const {error}=await supabase.from("user_follows").delete().eq("follower_id",req.socialUserId).eq("followed_id",req.params.userId); if(error) throw error; res.json({success:true,following:false}); }
    catch(e){fail(res,e,"Could not unfollow user.");}
  });
  app.get("/api/social/feed", signedIn, async(req,res)=>{
    try {
      const {data:follows,error:fe}=await supabase.from("user_follows").select("followed_id").eq("follower_id",req.socialUserId);
      if(fe) throw fe;
      const ids=[req.socialUserId,...(follows||[]).map(x=>x.followed_id)];
      const {data,error}=await supabase.from("posts").select("*").in("user_id",ids).order("created_at",{ascending:false}).limit(40);
      if(error) throw error; res.json({posts:data||[],mode:"following"});
    } catch(e){fail(res,e,"Could not load your feed.");}
  });

  // Stories expire after 24 hours. Uploads use existing ShrekBook media flow; this endpoint stores a URL only.
  app.get("/api/social/stories", signedIn, async(req,res)=>{
    try { const {data,error}=await supabase.from("shrek_stories").select("id,user_id,media_url,caption,created_at,expires_at")
      .gt("expires_at",new Date().toISOString()).order("created_at",{ascending:false}).limit(100);
      if(error) throw error; res.json({stories:data||[]}); }
    catch(e){fail(res,e,"Could not load Stories.");}
  });
  app.post("/api/social/stories", signedIn, async(req,res)=>{
    const media=clean(req.body?.media_url,2000), caption=clean(req.body?.caption,300);
    if(!media) return res.status(400).json({error:"A media URL is required."});
    try { const {data,error}=await supabase.from("shrek_stories").insert({user_id:req.socialUserId,media_url:media,caption}).select().single();
      if(error) throw error; res.status(201).json({story:data}); }
    catch(e){fail(res,e,"Could not publish Story.");}
  });

  // Groups: public groups can be joined immediately; private groups create a pending request.
  app.get("/api/social/groups", signedIn, async(req,res)=>{
    try {
      const {data,error}=await supabase.from("shrek_groups")
        .select("id,owner_id,name,description,visibility,created_at")
        .eq("visibility","public").order("created_at",{ascending:false}).limit(50);
      if(error) throw error;
      const groups=data||[], ids=groups.map(group=>group.id);
      const memberships=ids.length
        ? await supabase.from("shrek_group_members").select("group_id,status,role")
            .eq("user_id",req.socialUserId).in("group_id",ids)
        : {data:[],error:null};
      if(memberships.error) throw memberships.error;
      const byGroup=new Map((memberships.data||[]).map(row=>[row.group_id,row]));
      res.json({groups:groups.map(group=>{
        const membership=byGroup.get(group.id);
        return {...group,membership_status:membership?.status||null,membership_role:membership?.role||null};
      })});
    } catch(e){fail(res,e,"Could not load Groups.");}
  });
  app.post("/api/social/groups", signedIn, async(req,res)=>{
    const name=clean(req.body?.name,60), description=clean(req.body?.description,500), visibility=req.body?.visibility==="private"?"private":"public";
    if(name.length<2) return res.status(400).json({error:"Group name must be at least 2 characters."});
    try { const {data,error}=await supabase.from("shrek_groups").insert({owner_id:req.socialUserId,name,description,visibility}).select().single();
      if(error) throw error;
      const {error:me}=await supabase.from("shrek_group_members").insert({group_id:data.id,user_id:req.socialUserId,role:"owner",status:"active"});
      if(me) {
        const rollback=await supabase.from("shrek_groups").delete().eq("id",data.id);
        if(rollback.error) console.error("[SOCIAL EXPANSION] Group creation rollback failed:",rollback.error);
        throw me;
      }
      res.status(201).json({group:data}); }
    catch(e){fail(res,e,"Could not create Group.");}
  });
  app.post("/api/social/groups/:id/join", signedIn, async(req,res)=>{
    try {
      const {data:g,error:ge}=await supabase.from("shrek_groups")
        .select("id,visibility,owner_id").eq("id",req.params.id).maybeSingle();
      if(ge) throw ge;
      if(!g) return res.status(404).json({error:"Group not found."});
      const {data:existing,error:me}=await supabase.from("shrek_group_members")
        .select("status,role").eq("group_id",g.id).eq("user_id",req.socialUserId).maybeSingle();
      if(me) throw me;
      if(existing) return res.json({success:true,status:existing.status,already_member:existing.status==="active"});
      const status=g.visibility==="public"?"active":"pending";
      const {error}=await supabase.from("shrek_group_members")
        .insert({group_id:g.id,user_id:req.socialUserId,status,role:"member"});
      if(error) {
        if(error.code==="23505") return res.json({success:true,status,already_member:true});
        throw error;
      }
      res.status(201).json({success:true,status,already_member:false});
    } catch(e){fail(res,e,"Could not join Group.");}
  });
  app.delete("/api/social/groups/:id/membership", signedIn, async(req,res)=>{
    try {
      const {data:membership,error:me}=await supabase.from("shrek_group_members")
        .select("role").eq("group_id",req.params.id).eq("user_id",req.socialUserId).maybeSingle();
      if(me) throw me;
      if(!membership) return res.status(404).json({error:"You are not a member of this Group."});
      if(membership.role==="owner") return res.status(409).json({error:"The Group owner cannot leave. Transfer ownership or delete the Group first."});
      const {error}=await supabase.from("shrek_group_members").delete()
        .eq("group_id",req.params.id).eq("user_id",req.socialUserId);
      if(error) throw error;
      res.json({success:true});
    } catch(e){fail(res,e,"Could not leave Group.");}
  });
  app.get("/api/social/groups/:id/posts", signedIn, async(req,res)=>{
    try { const {data:m,error:me}=await supabase.from("shrek_group_members").select("status").eq("group_id",req.params.id).eq("user_id",req.socialUserId).maybeSingle();
      if(me) throw me; if(m?.status!=="active") return res.status(403).json({error:"Join this Group to view its posts."});
      const {data,error}=await supabase.from("shrek_group_posts").select("*").eq("group_id",req.params.id).order("created_at",{ascending:false}).limit(50);
      if(error) throw error; res.json({posts:data||[]}); }
    catch(e){fail(res,e,"Could not load Group posts.");}
  });
  app.post("/api/social/groups/:id/posts", signedIn, async(req,res)=>{
    const content=clean(req.body?.content,5000); if(!content) return res.status(400).json({error:"Post cannot be empty."});
    try { const {data:m,error:me}=await supabase.from("shrek_group_members").select("status").eq("group_id",req.params.id).eq("user_id",req.socialUserId).maybeSingle();
      if(me) throw me; if(m?.status!=="active") return res.status(403).json({error:"You must be an active Group member."});
      const {data,error}=await supabase.from("shrek_group_posts").insert({group_id:req.params.id,author_id:req.socialUserId,content}).select().single();
      if(error) throw error; res.status(201).json({post:data}); }
    catch(e){fail(res,e,"Could not publish Group post.");}
  });

  // Polls and one-vote-per-user.
  app.get("/api/social/polls", signedIn, async(req,res)=>{
    try {
      const {data,error}=await supabase.from("shrek_polls").select("*").order("created_at",{ascending:false}).limit(50);
      if(error) throw error;
      const polls=data||[];
      const ids=polls.map(p=>p.id);
      const voteResult=ids.length
        ? await supabase.from("shrek_poll_votes").select("poll_id,user_id,option_index").in("poll_id",ids)
        : {data:[],error:null};
      if(voteResult.error) throw voteResult.error;
      const votesByPoll=new Map();
      for(const vote of voteResult.data||[]){
        if(!votesByPoll.has(vote.poll_id)) votesByPoll.set(vote.poll_id,{counts:[],my_vote:null});
        const stats=votesByPoll.get(vote.poll_id);
        stats.counts[vote.option_index]=(stats.counts[vote.option_index]||0)+1;
        if(vote.user_id===req.socialUserId) stats.my_vote=vote.option_index;
      }
      res.json({polls:polls.map(p=>{
        const stats=votesByPoll.get(p.id)||{counts:[],my_vote:null};
        return {...p,vote_counts:(p.options||[]).map((_,i)=>stats.counts[i]||0),my_vote:stats.my_vote};
      })});
    } catch(e){fail(res,e,"Could not load Polls.");}
  });
  app.post("/api/social/polls", signedIn, async(req,res)=>{
    const question=clean(req.body?.question,240), options=Array.isArray(req.body?.options)?req.body.options.map(x=>clean(x,80)).filter(Boolean):[];
    const uniqueOptions=new Set(options.map(option=>option.toLocaleLowerCase()));
    if(question.length<5||options.length<2||options.length>6||uniqueOptions.size!==options.length) return res.status(400).json({error:"Polls need a question and 2–6 unique options."});
    try { const {data,error}=await supabase.from("shrek_polls").insert({author_id:req.socialUserId,question,options}).select().single();
      if(error) throw error; res.status(201).json({poll:data}); }
    catch(e){fail(res,e,"Could not create Poll.");}
  });
  app.post("/api/social/polls/:id/vote", signedIn, async(req,res)=>{
    const option=Number(req.body?.option_index);
    if(!Number.isInteger(option)||option<0||option>5) return res.status(400).json({error:"Invalid poll option."});
    try {
      const {data:p,error:pe}=await supabase.from("shrek_polls")
        .select("options,closes_at").eq("id",req.params.id).maybeSingle();
      if(pe) throw pe;
      if(!p) return res.status(404).json({error:"Poll not found."});
      if(option>=p.options.length) return res.status(400).json({error:"That option does not exist."});
      if(p.closes_at&&new Date(p.closes_at)<new Date()) return res.status(409).json({error:"This Poll is closed."});
      const {data:existing,error:ve}=await supabase.from("shrek_poll_votes")
        .select("option_index").eq("poll_id",req.params.id).eq("user_id",req.socialUserId).maybeSingle();
      if(ve) throw ve;
      if(existing) return res.status(409).json({error:"You have already voted in this Poll."});
      const {error}=await supabase.from("shrek_poll_votes")
        .insert({poll_id:req.params.id,user_id:req.socialUserId,option_index:option});
      if(error&&error.code==="23505") return res.status(409).json({error:"You have already voted in this Poll."});
      if(error) throw error;
      res.json({success:true});
    } catch(e){fail(res,e,"Could not record vote.");}
  });

  // Events.
  app.get("/api/social/events", signedIn, async(req,res)=>{
    try {
      const {data,error}=await supabase.from("shrek_events").select("*").eq("visibility","public").gte("starts_at",new Date(Date.now()-86400000).toISOString()).order("starts_at").limit(100);
      if(error) throw error;
      const events=data||[], ids=events.map(event=>event.id);
      const rsvps=ids.length
        ? await supabase.from("shrek_event_rsvps").select("event_id,user_id,response").in("event_id",ids)
        : {data:[],error:null};
      if(rsvps.error) throw rsvps.error;
      const stats=new Map();
      for(const row of rsvps.data||[]){
        if(!stats.has(row.event_id)) stats.set(row.event_id,{going:0,interested:0,not_going:0,my_response:null});
        const item=stats.get(row.event_id);
        item[row.response]=(item[row.response]||0)+1;
        if(row.user_id===req.socialUserId) item.my_response=row.response;
      }
      res.json({events:events.map(event=>({...event,rsvp_stats:stats.get(event.id)||{going:0,interested:0,not_going:0,my_response:null}}))});
    } catch(e){fail(res,e,"Could not load Events.");}
  });
  app.post("/api/social/events", signedIn, async(req,res)=>{
    const title=clean(req.body?.title,100), starts_at=req.body?.starts_at;
    if(title.length<3||!starts_at||!Number.isFinite(Date.parse(starts_at))) return res.status(400).json({error:"Provide an event title and valid start time."});
    try { const {data,error}=await supabase.from("shrek_events").insert({creator_id:req.socialUserId,title,description:clean(req.body?.description,1500),starts_at:new Date(starts_at).toISOString(),location_label:clean(req.body?.location_label,120)}).select().single();
      if(error) throw error; res.status(201).json({event:data}); }
    catch(e){fail(res,e,"Could not create Event.");}
  });
  app.post("/api/social/events/:id/rsvp", signedIn, async(req,res)=>{
    const response=["going","interested","not_going"].includes(req.body?.response)?req.body.response:"going";
    try { const {error}=await supabase.from("shrek_event_rsvps").upsert({event_id:req.params.id,user_id:req.socialUserId,response},{onConflict:"event_id,user_id"});
      if(error) throw error; res.json({success:true,response}); }
    catch(e){fail(res,e,"Could not save RSVP.");}
  });

  // Private messages: first contact is a request; messages unlock only after recipient accepts.
  app.get("/api/social/dm/threads", signedIn, async(req,res)=>{
    try { const {data,error}=await supabase.from("shrek_dm_threads").select("*").or("user_a.eq."+req.socialUserId+",user_b.eq."+req.socialUserId).order("updated_at",{ascending:false}).limit(50);
      if(error) throw error; res.json({threads:data||[]}); }
    catch(e){fail(res,e,"Could not load messages.");}
  });
  app.post("/api/social/dm/request", signedIn, async(req,res)=>{
    const target=clean(req.body?.user_id,80); if(!target||target===req.socialUserId) return res.status(400).json({error:"Choose another user."});
    try {
      if(await blocked(req.socialUserId,target)) return res.status(403).json({error:"Messaging is unavailable."});
      const [a,b]=[req.socialUserId,target].sort();
      const {data:existing,error:ee}=await supabase.from("shrek_dm_threads").select("*").eq("user_a",a).eq("user_b",b).maybeSingle();
      if(ee) throw ee; if(existing) return res.json({thread:existing,existing:true});
      const {data,error}=await supabase.from("shrek_dm_threads").insert({user_a:a,user_b:b,requested_by:req.socialUserId}).select().single();
      if(error) throw error; res.status(201).json({thread:data});
    } catch(e){fail(res,e,"Could not send message request.");}
  });
  app.post("/api/social/dm/:id/respond", signedIn, async(req,res)=>{
    const status=req.body?.accept===true?"accepted":"declined";
    try { const {data:t,error:te}=await supabase.from("shrek_dm_threads").select("*").eq("id",req.params.id).maybeSingle();
      if(te) throw te; if(!t||![t.user_a,t.user_b].includes(req.socialUserId)) return res.status(404).json({error:"Request not found."});
      if(t.requested_by===req.socialUserId) return res.status(403).json({error:"Only the recipient can respond."});
      const {error}=await supabase.from("shrek_dm_threads").update({status,updated_at:new Date().toISOString()}).eq("id",t.id);
      if(error) throw error; res.json({success:true,status}); }
    catch(e){fail(res,e,"Could not update request.");}
  });
  app.get("/api/social/dm/:id/messages", signedIn, async(req,res)=>{
    try { const {data:t,error:te}=await supabase.from("shrek_dm_threads").select("*").eq("id",req.params.id).maybeSingle();
      if(te) throw te; if(!t||![t.user_a,t.user_b].includes(req.socialUserId)) return res.status(404).json({error:"Conversation not found."});
      if(t.status!=="accepted") return res.status(403).json({error:"This message request has not been accepted."});
      if(await blocked(t.user_a,t.user_b)) return res.status(403).json({error:"Messaging is unavailable."});
      const {data,error}=await supabase.from("shrek_dm_messages").select("id,sender_id,content,created_at").eq("thread_id",t.id).order("created_at").limit(100);
      if(error) throw error; res.json({messages:data||[]}); }
    catch(e){fail(res,e,"Could not load conversation.");}
  });
  app.post("/api/social/dm/:id/messages", signedIn, async(req,res)=>{
    const content=clean(req.body?.content,4000); if(!content) return res.status(400).json({error:"Message cannot be empty."});
    try { const {data:t,error:te}=await supabase.from("shrek_dm_threads").select("*").eq("id",req.params.id).maybeSingle();
      if(te) throw te; if(!t||![t.user_a,t.user_b].includes(req.socialUserId)||t.status!=="accepted") return res.status(403).json({error:"Conversation unavailable."});
      if(await blocked(t.user_a,t.user_b)) return res.status(403).json({error:"Messaging is unavailable."});
      const {data,error}=await supabase.from("shrek_dm_messages").insert({thread_id:t.id,sender_id:req.socialUserId,content}).select().single();
      if(error) throw error; await supabase.from("shrek_dm_threads").update({updated_at:new Date().toISOString()}).eq("id",t.id);
      res.status(201).json({message:data}); }
    catch(e){fail(res,e,"Could not send message.");}
  });
  app.post("/api/social/block/:userId", signedIn, async(req,res)=>{
    if(req.params.userId===req.socialUserId) return res.status(400).json({error:"You cannot block yourself."});
    try { const {error}=await supabase.from("shrek_user_blocks").upsert({blocker_id:req.socialUserId,blocked_id:req.params.userId},{onConflict:"blocker_id,blocked_id"});
      if(error) throw error; const [a,b]=[req.socialUserId,req.params.userId].sort();
      await supabase.from("shrek_dm_threads").update({status:"blocked"}).eq("user_a",a).eq("user_b",b);
      res.json({success:true}); }
    catch(e){fail(res,e,"Could not block user.");}
  });
  app.post("/api/social/report", signedIn, async(req,res)=>{
    const type=["user","post","message","group","event"].includes(req.body?.target_type)?req.body.target_type:null;
    const target=clean(req.body?.target_id,100), reason=clean(req.body?.reason,1000);
    if(!type||!target||reason.length<5) return res.status(400).json({error:"Choose what to report and provide a reason."});
    try { const {data,error}=await supabase.from("shrek_reports").insert({reporter_id:req.socialUserId,target_type:type,target_id:target,reason}).select("id").single();
      if(error) throw error; res.status(201).json({success:true,report_id:data.id}); }
    catch(e){fail(res,e,"Could not submit report.");}
  });

  // Collections, profile appearance and discoverable hashtags.
  app.get("/api/social/collections", signedIn, async(req,res)=>{
    try { const {data,error}=await supabase.from("shrek_collections").select("*").or("user_id.eq."+req.socialUserId+",visibility.eq.public").order("created_at",{ascending:false}).limit(50);
      if(error) throw error; res.json({collections:data||[]}); }
    catch(e){fail(res,e,"Could not load Collections.");}
  });
  app.post("/api/social/collections", signedIn, async(req,res)=>{
    const title=clean(req.body?.title,80); if(!title) return res.status(400).json({error:"Collection title is required."});
    try { const {data,error}=await supabase.from("shrek_collections").insert({user_id:req.socialUserId,title,description:clean(req.body?.description,500),visibility:req.body?.visibility==="public"?"public":"private"}).select().single();
      if(error) throw error; res.status(201).json({collection:data}); }
    catch(e){fail(res,e,"Could not create Collection.");}
  });
  app.post("/api/social/collections/:id/items", signedIn, async(req,res)=>{
    const postId=clean(req.body?.post_id,80); if(!/^[0-9a-f-]{36}$/i.test(postId)) return res.status(400).json({error:"Invalid post."});
    try { const {data:c,error:ce}=await supabase.from("shrek_collections").select("user_id").eq("id",req.params.id).maybeSingle();
      if(ce) throw ce; if(!c||c.user_id!==req.socialUserId) return res.status(404).json({error:"Collection not found."});
      const {error}=await supabase.from("shrek_collection_items").upsert({collection_id:req.params.id,post_id:postId},{onConflict:"collection_id,post_id"});
      if(error) throw error; res.json({success:true}); }
    catch(e){fail(res,e,"Could not save post.");}
  });
  app.get("/api/social/profile/customization", signedIn, async(req,res)=>{
    try { const {data,error}=await supabase.from("shrek_profile_customization").select("*").eq("user_id",req.socialUserId).maybeSingle();
      if(error) throw error; res.json({customization:data||{banner_url:"",profile_theme:"default",featured_post_id:null}}); }
    catch(e){fail(res,e,"Could not load profile settings.");}
  });
  app.put("/api/social/profile/customization", signedIn, async(req,res)=>{
    const theme=["default","dark","forest","ocean","sunset"].includes(req.body?.profile_theme)?req.body.profile_theme:"default";
    const banner=clean(req.body?.banner_url,2000);
    if(banner && !/^https:\/\//i.test(banner)) return res.status(400).json({error:"Banner URL must use HTTPS."});
    const featured=req.body?.featured_post_id==null?null:clean(req.body.featured_post_id,80);
    if(featured!==null&&!/^[0-9a-f-]{36}$/i.test(featured)) return res.status(400).json({error:"Invalid featured post."});
    try { const {data,error}=await supabase.from("shrek_profile_customization").upsert({user_id:req.socialUserId,banner_url:banner,profile_theme:theme,featured_post_id:featured,updated_at:new Date().toISOString()},{onConflict:"user_id"}).select().single();
      if(error) throw error; res.json({customization:data}); }
    catch(e){fail(res,e,"Could not save profile settings.");}
  });
  app.get("/api/social/trending", signedIn, async(req,res)=>{
    try {
      const {data,error}=await supabase.from("posts").select("content,created_at").order("created_at",{ascending:false}).limit(1000);
      if(error) throw error;
      const counts=new Map();
      for(const post of data||[]){
        const tags=(post.content||"").match(/#[\p{L}\p{N}_]{1,40}/gu)||[];
        for(const raw of tags){const tag=raw.slice(1).toLowerCase();counts.set(tag,(counts.get(tag)||0)+1);}
      }
      const hashtags=[...counts.entries()].sort((a,b)=>b[1]-a[1]).slice(0,20).map(([tag,count])=>({tag,count}));
      res.json({hashtags});
    } catch(e){fail(res,e,"Could not load trending hashtags.");}
  });
  app.post("/api/social/hashtags/index/:postId", signedIn, async(req,res)=>{
    const postId=clean(req.params.postId,80); if(!/^[0-9a-f-]{36}$/i.test(postId)) return res.status(400).json({error:"Invalid post."});
    const body=clean(req.body?.content,5000); const tags=[...new Set((body.match(/#[\p{L}\p{N}_]{1,40}/gu)||[]).map(x=>x.slice(1).toLowerCase()))].slice(0,15);
    try {
      const {data:post,error:postError}=await supabase.from("posts").select("id,user_id").eq("id",postId).maybeSingle();
      if(postError) throw postError; if(!post||post.user_id!==req.socialUserId) return res.status(404).json({error:"Post not found."});
      const {error:de}=await supabase.from("shrek_post_hashtags").delete().eq("post_id",postId); if(de) throw de;
      if(tags.length){const {error}=await supabase.from("shrek_post_hashtags").insert(tags.map(tag=>({post_id:postId,tag})));if(error)throw error;}
      res.json({success:true,hashtags:tags}); }
    catch(e){fail(res,e,"Could not index hashtags.");}
  });

  // Invite codes are generated server-side; referral credit is informational only.
  app.get("/api/social/referral", signedIn, async(req,res)=>{
    try { let {data,error}=await supabase.from("shrek_referrals").select("code,uses").eq("owner_id",req.socialUserId).maybeSingle();
      if(error) throw error;
      if(!data){const code=crypto.randomBytes(5).toString("hex").toUpperCase(); const made=await supabase.from("shrek_referrals").insert({owner_id:req.socialUserId,code}).select("code,uses").single(); if(made.error) throw made.error; data=made.data;}
      res.json({referral:data}); }
    catch(e){fail(res,e,"Could not load invite code.");}
  });

  // Challenges are staff-created; members may submit one entry per challenge.
  app.get("/api/social/challenges", signedIn, async(req,res)=>{
    try { const {data,error}=await supabase.from("shrek_challenges").select("*").eq("active",true).order("starts_at",{ascending:false}).limit(30);
      if(error) throw error; res.json({challenges:data||[]}); }
    catch(e){fail(res,e,"Could not load Challenges.");}
  });
  app.post("/api/social/challenges/:id/enter", signedIn, async(req,res)=>{
    const entry=clean(req.body?.entry_text,2000); if(!entry) return res.status(400).json({error:"Write an entry first."});
    try { const {data:c,error:ce}=await supabase.from("shrek_challenges").select("id,active,ends_at").eq("id",req.params.id).maybeSingle();
      if(ce) throw ce; if(!c||!c.active||(c.ends_at&&Date.parse(c.ends_at)<Date.now())) return res.status(404).json({error:"Challenge is closed."});
      const {error}=await supabase.from("shrek_challenge_entries").upsert({challenge_id:c.id,user_id:req.socialUserId,entry_text:entry},{onConflict:"challenge_id,user_id"});
      if(error) throw error; res.json({success:true}); }
    catch(e){fail(res,e,"Could not submit Challenge entry.");}
  });

  app.get("/api/social/suggested", signedIn, async(req,res)=>{
    try {
      const {data:follows,error:fe}=await supabase.from("user_follows").select("followed_id").eq("follower_id",req.socialUserId);
      if(fe) throw fe;
      const excluded=[req.socialUserId,...(follows||[]).map(x=>x.followed_id)];
      const {data,error}=await supabase.from("profiles").select("id,username,display_name,avatar,bio").not("id","in","("+excluded.join(",")+")").order("created_at",{ascending:false}).limit(20);
      if(error) throw error; res.json({users:data||[]});
    } catch(e){fail(res,e,"Could not load suggested users.");}
  });
  app.get("/api/social/profile/:userId", signedIn, async(req,res)=>{
    try {
      const {data:profile,error:pe}=await supabase.from("profiles").select("id,username,display_name,avatar,bio,created_at").eq("id",req.params.userId).maybeSingle();
      if(pe) throw pe; if(!profile) return res.status(404).json({error:"Profile not found."});
      const [followers,following,posts,custom]=await Promise.all([
        supabase.from("user_follows").select("follower_id",{count:"exact",head:true}).eq("followed_id",profile.id),
        supabase.from("user_follows").select("followed_id",{count:"exact",head:true}).eq("follower_id",profile.id),
        supabase.from("posts").select("id",{count:"exact",head:true}).eq("user_id",profile.id),
        supabase.from("shrek_profile_customization").select("banner_url,profile_theme,featured_post_id").eq("user_id",profile.id).maybeSingle()
      ]);
      for(const result of [followers,following,posts,custom]) if(result.error) throw result.error;
      res.json({profile,stats:{followers:followers.count||0,following:following.count||0,posts:posts.count||0},customization:custom.data||null});
    } catch(e){fail(res,e,"Could not load creator profile.");}
  });
  app.get("/api/social/creator/analytics", signedIn, async(req,res)=>{
    try {
      const [posts,followers,following,stories,groups]=await Promise.all([
        supabase.from("posts").select("id,created_at",{count:"exact"}).eq("user_id",req.socialUserId),
        supabase.from("user_follows").select("follower_id",{count:"exact",head:true}).eq("followed_id",req.socialUserId),
        supabase.from("user_follows").select("followed_id",{count:"exact",head:true}).eq("follower_id",req.socialUserId),
        supabase.from("shrek_stories").select("id",{count:"exact",head:true}).eq("user_id",req.socialUserId),
        supabase.from("shrek_groups").select("id",{count:"exact",head:true}).eq("owner_id",req.socialUserId)
      ]);
      for(const result of [posts,followers,following,stories,groups]) if(result.error) throw result.error;
      res.json({analytics:{posts:posts.count||0,followers:followers.count||0,following:following.count||0,stories:stories.count||0,groups_owned:groups.count||0}});
    } catch(e){fail(res,e,"Could not load creator analytics.");}
  });
  app.get("/api/social/hashtags/:tag/posts", signedIn, async(req,res)=>{
    const tag=clean(req.params.tag,40).toLowerCase().replace(/^#/,"");
    if(!/^[\p{L}\p{N}_]{1,40}$/u.test(tag)) return res.status(400).json({error:"Invalid hashtag."});
    try {
      const {data,error}=await supabase.from("posts").select("id,user_id,content,image_url,created_at").order("created_at",{ascending:false}).limit(1000);
      if(error) throw error;
      const needle=new RegExp("(^|[^\\p{L}\\p{N}_])#"+tag+"(?![\\p{L}\\p{N}_])","iu");
      const matches=(data||[]).filter(post=>needle.test(post.content||"")).slice(0,50);
      const ids=[...new Set(matches.map(post=>post.user_id))];
      const profileResult=ids.length
        ? await supabase.from("profiles").select("id,username,display_name,avatar").in("id",ids)
        : {data:[],error:null};
      if(profileResult.error) throw profileResult.error;
      const profiles=new Map((profileResult.data||[]).map(profile=>[profile.id,profile]));
      res.json({tag,posts:matches.map(post=>({...post,...(profiles.get(post.user_id)||{})}))});
    } catch(e){fail(res,e,"Could not load hashtag posts.");}
  });

};
