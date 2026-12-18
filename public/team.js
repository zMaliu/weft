import { api, esc, showToast } from './lib.js';

function memberCard(member, modules, editable, owner) {
  const key = member.login || member.name;
  const isOwner = owner && member.login.toLowerCase() === owner.toLowerCase();
  const headings = ['分工', '编辑模块', '编辑任务'];
  const fields = ['modules', 'editModules', 'editTasks'];
  const controls = editable && !isOwner && member.login && modules.length
    ? '<fieldset class="team-permissions"><legend>模块分工和权限</legend>' +
      '<div class="team-permission-grid team-permission-labels"><span>模块</span>' + headings.map((label) => '<span>' + label + '</span>').join('') + '</div>' +
      modules.map((module) => '<div class="team-permission-grid"><span>' + esc(module.name) + '</span>' +
        fields.map((field, index) => '<input type="checkbox" data-permission="' + field + '" value="' + esc(module.id) +
          '" aria-label="' + esc(module.name + ' · ' + headings[index]) + '"' +
          ((member[field] || []).includes(module.id) ? ' checked' : '') + '>').join('') + '</div>').join('') + '</fieldset>'
    : '';
  return '<details class="team-member" data-member="' + esc(key) + '"><summary><strong>' + esc(member.name) + '</strong>' +
    (member.login ? '<span>@' + esc(member.login) + '</span>' : '') +
    (isOwner ? '<span>负责人</span>' : member.role ? '<span>' + esc(member.role) + '</span>' : '') + '</summary>' +
    '<div class="team-member-fields">' +
    (editable && member.login ? '<label>职责<input class="line-input" data-member-role maxlength="120" value="' + esc(member.role) + '"></label>' : '') +
    (controls || '<p class="empty-line">' + (isOwner ? '可管理本项目的全部模块、任务和代码审核。' :
      modules.length ? '分工：' + esc(modules.filter((module) => member.modules?.includes(module.id)).map((module) => module.name).join('、') || '待分配') :
        '建立模块后即可配置分工和编辑权限。') + '</p>') +
    '</div></details>';
}

export function createTeamPanel(ctx, { firstVisit = false } = {}) {
  const { project, team, github, framework, access } = ctx.data();
  const editable = access.canManageTeam;
  const owner = team.ownerLogin || github?.owner || '';
  const members = team.members.length ? team.members : owner ? [{ name: owner, login: owner, role: '' }] : [];
  const canConfigure = editable && members.some((member) => member.login);
  const canLink = editable && !project.archived && !github && ctx.workspaceAdmin?.();
  const manageGitHub = github
    ? '<a href="https://github.com/' + github.fullName.split('/').map(encodeURIComponent).join('/') + '/settings/access" target="_blank" rel="noopener">管理 GitHub 协作者 ↗</a>'
    : '';
  return {
    html: () => '<section class="team-focus"><form data-team-form>' +
      '<div class="focus-panel-head"><h2>' + (firstVisit ? '确认项目团队' : '团队与权限') + '</h2>' +
        (firstVisit ? '' : '<button type="button" class="btn btn--text" data-team-close>返回阶段</button>') + '</div>' +
      '<p class="team-leads">负责人 ' + esc(team.owner || owner || access.login || '待补充') +
        (access.login ? ' · 你以 @' + esc(access.login) + ' 登录' : '') + '</p>' +
      (github ? '<p class="team-source">成员来自 GitHub 协作者。' + (team.githubSyncedAt ? '' : ' 等待首次同步。') + '</p>'
        : '<p class="team-source">关联 GitHub 仓库后可同步协作者。</p>') +
      (canLink ? '<div class="team-link-repo"><label>GitHub 仓库 <input class="line-input" data-team-repo placeholder="owner/repo" maxlength="250"></label>'+
        '<button type="button" class="btn" data-link-team-repo>关联已有仓库</button></div>' : '') +
      (canConfigure ? '<label class="team-notes">团队说明 <textarea class="line-input" rows="2" name="description" maxlength="4000">' +
        esc(team.description) + '</textarea></label>' : team.description ? '<p>' + esc(team.description) + '</p>' : '') +
      '<div class="team-roster">' + (members.length ? members.map((member) => memberCard(member, framework.modules, editable, owner)).join('') :
        '<p class="empty-line">还没有团队成员。</p>') + '</div>' +
      '<p class="inline-error" role="alert" data-team-error hidden></p>' +
      '<div class="focus-panel-actions">' +
        (editable && github ? manageGitHub + '<button type="button" class="btn" data-sync-collaborators>同步协作者</button>' : '') +
        (firstVisit ? '<button type="button" class="btn ' + (canConfigure ? '' : 'btn--primary') + '" data-team-close>' +
          (canConfigure ? '稍后补充' : '继续项目') + '</button>' : '') +
        (canConfigure ? '<button type="submit" class="btn btn--primary">' + (firstVisit ? '保存并继续' : '保存团队') + '</button>' : '') +
      '</div></form></section>',
    bind(root) {
      const form = root.querySelector('[data-team-form]');
      const error = root.querySelector('[data-team-error]');
      let busy = false;
      root.querySelector('[data-team-close]')?.addEventListener('click', () => ctx.closeTeam());
      async function commit(button, path, body, close = false) {
        if (busy) return;
        busy = true;
        button.disabled = true;
        error.hidden = true;
        try {
          const data = await api(path, { method: 'POST', body: { project: project.id, ...body } });
          ctx.replaceData(data);
          showToast(close ? '团队已保存' : 'GitHub 协作者已同步');
          if (close) ctx.closeTeam();
          else ctx.repaint();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          button.disabled = false;
        } finally {
          busy = false;
        }
      }
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const values = [...form.querySelectorAll('[data-member]')].map((card) => {
          const row = { login: card.dataset.member, role: card.querySelector('[data-member-role]')?.value || '' };
          for (const field of ['modules', 'editModules', 'editTasks']) {
            row[field] = [...card.querySelectorAll('[data-permission="' + field + '"]:checked')].map((input) => input.value);
          }
          return row;
        });
        void commit(event.submitter, '/api/v2/project/team', { members: values, description: form.elements.description?.value }, true);
      });
      root.querySelector('[data-sync-collaborators]')?.addEventListener('click', (event) => {
        void commit(event.currentTarget, '/api/v2/project/team/sync', {});
      });
      const link=root.querySelector('[data-link-team-repo]');
      const repository=root.querySelector('[data-team-repo]');
      async function attach(){
        if(busy)return;
        const repo=repository.value.trim().replace(/^https:\/\/github\.com\//i,'').replace(/\/$/,'');
        if(!/^[\w-]+\/[\w.-]+$/.test(repo)||['.','..'].includes(repo.split('/')[1])){
          error.textContent='请输入 GitHub 仓库名称，格式为 owner/repo。';
          error.hidden=false;
          repository.focus();
          return;
        }
        busy=true;
        link.disabled=true;
        error.hidden=true;
        try{
          const value=await api('/api/v2/project/github/link',{method:'POST',signal:ctx.signal,body:{project:project.id,repo}});
          ctx.replaceData({...ctx.data(),github:value.github,team:value.team||ctx.data().team});
          ctx.repaint();
          showToast('GitHub 仓库已关联');
        }catch(err){
          if(ctx.signal?.aborted)return;
          error.textContent=err.message;
          error.hidden=false;
          link.disabled=false;
        }finally{busy=false;}
      }
      link?.addEventListener('click',()=>void attach());
      repository?.addEventListener('keydown',event=>{
        if(event.key==='Enter'){event.preventDefault();void attach();}
      });
    },
  };
}
