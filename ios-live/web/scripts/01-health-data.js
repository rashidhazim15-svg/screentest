/* Health-plan data — extracted verbatim from index.html (r102 split, order preserved). */

const weeks = [
  {
    d1:{icon:'bowl', title:'شوفان بالحليب والعسل والزبيب', desc:'شوفان مطبوخ ومحلى بقليل عسل مع بضع حبات زبيب', tags:['💚 كولون']},
    d2:{icon:'bowl', title:'شوربة عدس أصفر ناعمة بالليمون', desc:'مطحونة خفيفة مع عصرة ليمون حامض', tags:['🌿 حديد','🍋']},
    d3:{icon:'egg',  title:'بيض أومليت بالسبانخ', desc:'سبانخ مفرومة ومطبوخة جيداً بزيت الزيتون', tags:['🌿 حديد']},
    d4:{icon:'bowl', title:'فول مدمس مهروس ومصفى', desc:'متبل بكمون وزيت زيتون مع خبز أسمر', tags:['🌿 حديد','💚 كولون']}
  },
  {
    d1:{icon:'bowl', title:'حمص بطحينة مهروس ناعماً', desc:'برشة كمون وزيت زيتون وخبز', tags:['🌿 حديد','💚 كولون']},
    d2:{icon:'egg',  title:'بيضتان مسلوقتان مع خيار', desc:'سلق متوسط، مع قطعتين خيار مقشر', tags:['🌿 حديد','💚 كولون']},
    d3:{icon:'fruit',title:'سموذي موز وسبانخ وحليب', desc:'مع رشة عسل - خيار سريع وغني', tags:['🌿 حديد']},
    d4:{icon:'wrap', title:'خبز بطحينة السمسم ودبس التمر', desc:'أو بالعسل بدل الدبس', tags:['🌿 حديد']}
  },
  {
    d1:{icon:'wrap', title:'طبق لبنة بالزيت والزيتون', desc:'مع خبز محمص', tags:['💚 كولون']},
    d2:{icon:'bowl', title:'بطاطا مسلوقة ومهروسة بالكمون', desc:'رشة زيت زيتون وقليل ملح', tags:['💚 كولون']},
    d3:{icon:'egg',  title:'عجة بيض بالبقدونس', desc:'بقدونس مفروم ناعماً، مطبوخة بزيت الزيتون', tags:['🌿 حديد']},
    d4:{icon:'wrap', title:'جبنة بيضاء بلدية بحبة البركة', desc:'مع توست أو خبز، قليلة الملح', tags:['💚 كولون']}
  },
  {
    d1:{icon:'milk', title:'مهلبية الشوفان بالحليب والعسل', desc:'شوفان مطحون مع رشة سمسم محمص', tags:['💚 كولون']},
    d2:{icon:'wrap', title:'جبن قريش مع خبز وخيار', desc:'قطع خيار مقشرة وخبز أسمر', tags:['💚 كولون']},
    d3:{icon:'milk', title:'زبادي بالعسل والسمسم', desc:'لبن رايب مع ملعقة صغيرة عسل', tags:['💚 كولون']},
    d4:{icon:'bowl', title:'شوربة عدس أصفر ناعمة بالليمون', desc:'نفس فكرة الأسبوع الأول - وجبة أساسية بتستاهل تتكرر', tags:['🌿 حديد','🍋']}
  }
];

let currentWeek = 0;

function renderWeek(i){
  document.getElementById('week-label').textContent = 'الأسبوع ' + '١٢٣٤'[i] + ' من ٤';
  ['d1','d2','d3','d4'].forEach(function(key, idx){
    const day = weeks[i][key];
    const n = idx + 1;
    document.getElementById('meal-' + n + '-photo').setAttribute('href', '#dish-' + day.icon);
    document.getElementById('meal-' + n + '-title').textContent = day.title;
    document.getElementById('meal-' + n + '-desc').textContent = day.desc;
    const tagsWrap = document.getElementById('meal-' + n + '-tags');
    tagsWrap.innerHTML = day.tags.map(function(t){ return '<span class="tag">' + t + '</span>'; }).join('');
    const titleEl = document.getElementById('meal-' + n + '-title');
    titleEl.style.animation = 'none';
    void titleEl.offsetWidth;
    titleEl.style.animation = 'popIn .3s ease both';
  });
}

document.getElementById('next-week-btn').addEventListener('click', function(){
  currentWeek = (currentWeek + 1) % weeks.length;
  renderWeek(currentWeek);
});

renderWeek(0);
