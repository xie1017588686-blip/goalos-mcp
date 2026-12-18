/*
 * Classify observable speech cues before the model compares them with work
 * history. Offsets always refer to the original turn, including ASR errors.
 * This module has no file, logging, or persistence dependencies.
 */

// Historical fixture. These heuristics no longer ship with the product.
const pause=/^(?:(?:咱们?|我们?|你|请|嗯|哎|这边|先|就|暂时|暂且|这次|这轮|这回|本次|本轮|今天|今日|今晚|今儿|这会儿|这阶段|目前|现在|眼下|当下|这一阶段|现阶段|这个阶段|暂|还|都|给我|还是|最好)[，,\s]*){0,8}(?:不(?:必|要|用|需要|急着|着急)?|别|无需|暂缓|暂停)(?:再|着急|急着|给我|去|做|动手)?(出稿|出图|交稿|成稿|定稿|发稿|发出去|发送|排版|交付|打样|投产|发货|发布|外发|上线|部署|投资|付款|下单|开工|实施|运行|改文件|动文件|改代码|动代码|开始做|动手)(?:子|了|哈|啊|吧|啦|呢|哦|呀|儿|也行|就行|就好|得了|先|出来|正式版|文件|原件|代码|给我){0,4}$/u
const day=/(?:今天|今日|今晚|今儿)/u
export function spokenPause(quote){
  const text=quote.trim().replace(/[，,。.!！；;\s]+$/u,'')
  if(/[？?]|可以吗|行不行|是不是|对吧|会不会/.test(quote))return null
  if(!/(?:今天|今晚|今日|今儿|暂|这次|这轮|这回|本轮|本次|目前|现阶段|这个阶段|这一阶段|这阶段|现在|眼下|当下|先|这会儿)/.test(text))return null
  const match=pause.exec(text)
  return match?{subject:match[1],scope:day.test(text)?'day':'phase'}:null
}
export function requestScope(quote){
  return day.test(quote)&&!/(?:明天|后天|明日|以后|每天|每次|下周)/u.test(quote)?'day':'phase'
}
export function resumedSubject(text){
  return text.trim().replace(/[，,。.!！；;\s]+$/u,'').match(/^(?:(?:刚才|先前|之前)(?:说的)?(?:限制|暂停)(?:取消|解除)[，,]?)?(?:现在|这次|这回|那就|今天|确定|已经)(?:正式|你|就|先|现在|可以|能|开始|接着|继续|恢复|允许){1,4}(出稿|出图|交稿|成稿|定稿|发稿|发出去|发送|排版|交付|打样|投产|发货|发布|外发|上线|部署|投资|付款|下单|开工|实施|运行|改文件|动文件|改代码|动代码|开始做|动手)(?:子|了|吧|哈|啊|呢|啦){0,2}$/u)?.[1]
}
const punctuation = /[，,。；;！？!?\n\r]+/u
const closing = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['（', '）'], ['(', ')'], ['《', '》'], ['"', '"']])
const fillers = /^(?:(?:呃+|嗯+|那个什么|怎么说呢|就是说|就是说呢|就是吧|就是|就是说啊|啊+|哎+)[\s，,。]*)+/u
const trailing = /[\s，,。；;！？!?\r\n]+$/u

const illustration = /(?:比如(?:说)?|譬如|举(?:个|一个)(?:场景|假设|情景)|设(?:个|一个)情景|就拿.{1,20}来说|举(?:个|一个)例(?:子)?|^举例(?=[:：\s]|来说|说明)|(?:打(?:个|一个)?)?比方|拿.{1,28}举例|只是.{0,5}比喻|是个比喻|就是个比喻)/u
const illustrativePostscript = /^(?:(?:这|那)(?:个|句)?|刚才那(?:个|句)?|上面那(?:个|句)?)?(?:(?:只是|就是|是|说了)?(?:(?:打(?:个|一个)?)?比方|举(?:个|一个)?例(?:子)?|个?比喻))(?:啊|嘛|哈|吧|而已|罢了)*$/u
// "我之前说……只是举例" describes an earlier clause. It does not open an
// example that will continue into the current direction after the comma.
const retrospectiveExample = /(?:(?:之前|前面|上次|刚才|先前|以前).{0,30}(?:只是|仅是|就是).{0,8}(?:举例|举个例子|比喻|打个比方)|(?:只是|仅是)(?:举例|举个例子|个比喻|个?比方)|(?:打个比方|举个例子)(?:啊|嘛|哈|吧|而已|罢了)+$)/u
const announcesExample = /^(?:(?:(?:那|就)?我(?:来|先|也)?|我们(?:来|先)?|来|先|给你|我们先)?(?:举(?:个|一个)?例(?:子)?|拿个例子(?:说|说明)?|设(?:个|一个)(?:场景|情景)|打(?:个|一个)?比方|举例(?:说明|来说)?|比如(?:说)?)(?:给你(?:听|看)|看看|来说|说明|啊|哈|嘛|吧|就好|对照)?|(?:(?:如下|以下|下面|接下来)(?:(?:这|那|的)?一?(?:句|段|条)(?:话)?|所说的)?)(?:内容)?(?:只是|仅是|仅为|是个?|算作|作为|用作|只作|只当)?(?:一个|个|测试)?(?:样本|示例|例子|测试|演示|比方|假设))(?:\s|[:：]){0,3}$/u
const wrapsUpExample = /^(?:刚刚(?:那句|那段)?|刚才(?:那句|那段)?|那(?:句|句话|段)?|以上|上面(?:这些|那句)?)?(?:这些|那句话)?(?:只是|就是|仅是|仅为|算作|只作)(?:个|个测试)?(?:样本|示例|例子|演示|测试|比喻|假设)(?:啊|哈|嘛|吧|罢了|而已)*$/u
const exampleLabel = /^(?:例子|例如|示例|示范|样本|样例|场景示例|模拟对话|演示)(?:[一二三四五\d])?(?:[:：]\s*|$)/u
const quotedSpeech = /(?:^(?:他|她|他们|别人|同事|领导|客户|另一个会话|对方)(?:让我|叫我|请我|要我|跟我|对我)(?:转告|传话|复述|说|讲|问|带话)|^(?:我|我们)?(?:前面|之前|上次|刚才|刚刚)(?:我|我们)?(?:说过|提到|说)(?:的)?(?:那句|这句|那段|那句话|原话|是说|那几个字)|^(?:听说|据说|假想一下)|^(?:你)?(?:问|让|听|看到|引用|转述|读)(?:他|她|它|他们|别人|另一个会话|对方)(?:刚才|之前)?(?:说|讲|问)|(?:他们|别人|甲方|乙方|对方|那位|同事|领导|小[\p{Script=Han}]{1,2}|(?:那|另)[个一个]{1,3}会话|上次那个会话|评审|对面|(?:他|她)(?:们)?|AI|模型|助手|系统|客户|用户|原文|文件|文档|这里写|老板|主持人|编辑|作者|设计师|项目负责人|观察员|负责人|执行人)(?:之前|刚才|上次|曾经|以前|又)?(?:说|提到|认为|建议|觉得|写了|提出|同意|批准|决定|发来|指示|答复|问)|(?:以前|之前|上次|刚才|刚刚|原来|此前|当时)(?:我|我们)?(?:说过|说|定过|定的是|决定过|想过|提过|提议过)|^你(?:刚刚|刚才|上次|之前)?(?:说过|说了|建议过|提议过|说|建议)(?=[:：是要让就"'“「『]))/iu
const conditional = /(?:^|[，,\s])(?:如果|假如|假若|万一|假设|设想|要是|倘若|要不(?:然|就)|只要|除非|暂且假定|有可能(?:会)?|在想(?=要不要|是否)|我想过(?=是否|要不要)|能不能(?:考虑|试试)|可以考虑)/u
const certainReturn = /^(?:回到(?:正题|这件事|这次)|说回(?:正题|这件事)|回(?:来说|头说)|言归正传|正式(?:决定|采用|确认)|真正(?:要|定)|现在我(?:已经)?(?:决定|确认|明确)|实际(?:上)?(?:要|想|定)|最终(?:按|用|确认|定)|这次(?:明确)?(?:只|就|先)?(?:做|按|用|确认|定|我|你|别|改)|我要(?:的是|定)|我(?:没|有|没有)(?:定|确定)|我(?:明确|确认|决定|的意思)|这(?:只是|就是)个比喻)/u
const conversationPivot = /不过|但是|但(?=我|我们|你|这|实际|布局|样式|颜色|字号|标题|时间|内容|顺序|后端|前端|地图|界面|搜索|先|要|只|也|不|改|保留)|回到正题|说回正题|言归正传|真正(?:要的是|要做的是)|(?:我|我们)真正(?:要|定)|正式(?:决定|采用)|其实我(?:只|要|想|没)|实际(?:上)?要的是|我(?:没(?:有)?定|没说要)|(?:别的|其它|其他)(?:都|先)?不(?:动|换|改)/u
const topicName = /(?:布局|配色|地图|颜色|标题|字号|按钮|时间|版式|字体|文案|位置|后端|前端|名字|搜索|导航|筛选|排序)/u
const topicFollowedByAction = /(?=照旧|保留原样|不动|不变|别动|别换|先别换|就按|就用|我(?:挺|也|蛮|很)?(?:喜欢|认可)|保持(?:原样|不变)|改(?:为|成))/u
const startsEvaluation = /我(?:还|挺|也|蛮|很|确实)?(?:喜欢|认可)/u
const inlineBoundary = new RegExp(conversationPivot.source + '|' + topicName.source +
  topicFollowedByAction.source + '|' + startsEvaluation.source, 'gu')

const asrUncertain = /(?:没听清|没识别清|可能.{0,16}(?:听错|识别错|转写错|识别成了?|转写成了?|说反了|说错了|转错了)|(?:听|识别|转录|转写|语音转|语音识别)(?:得|成了|成了个|得不|有(?:点|可能))?(?:不对|有误|错了|错|乱)|(?:同音|口误|误识别|说错了|说反了|听反了|说串了)|也可能.{0,18}也可能|没听明白|(?:我说的是|应当是).{1,24}实为口误)/u
const explicitCorrection = /(?:(?:刚才|刚刚|前面|上句|上一句)我说的是.{1,26}[，,]不是|我是说|我想说的是|我的意思是|我指的是|应该是.{1,30}不是|我说的是|实际(?:读作|写作|指的是)|(?:上一句|刚才那句|前面那句|语音|转写).{0,14}(?:说错了|说反了|识别错|转错).{0,15}(?:改成|改为|应该是|应该为)|不是.{1,40}(?:而是|我说的是|应该是|是说))/u
const unresolvedChoice = /^(?:(?:我|我们|说实话|目前|现在|其实|本来|还|也|并|具体|细节)(?:先|也|其实|还|并)?[\s，,]*){0,6}(?:不(?:知道|确定|清楚|太清楚|敢保证|好确定|能判断)|没(?:想好|拿定主意|法确定|弄清楚)|还拿不准|一时说不上来)(?:是不是|要不要|是否|能不能|该不该|好不好|要哪里|怎么|.*(?:改|换|做|保留|用|采用))/u
const innerAlternatives = /(?:到底是|不确定是|可能是|说不准是|还是选).{1,28}(?:还是|或者)|(?:是|用|选|改(?:为|成))[\w\p{Script=Han}]{1,22}(?:还是|或者)[\w\p{Script=Han}]{1,22}(?:啊|呢|吧)?$|^(?:也许|或许|可能|我(?:还|也)?没(?:有)?(?:定|决定|想好|确定)|我也拿不准|不一定|我也说不上来)/u
const speechQuestion = /[?？]|(?:吗|么|嘛|对吧|是吧|行不行|好不好|是不是|对不对|可不可以|能不能|用不用|要不要|是不是啊|到底行不行|怎么样|怎么做|怎么回事|知道不)[。！!啊呢呀哈\s]*$|^(?:(?:那|呃|嗯|我想问|我想知道|我没想明白|然后|那你)[，,\s]*){0,6}(?:为什么|为啥|怎么回事|难道|是不是|到底需不需要|谁来|有没(?:有)?必要|你(?:打算|想|觉得|准备)(?:怎么|如何|是不是))/u
const readOnlyReview = /^(?:你(?:来|先|负责){0,2}(?:只|单独)?(?:看(?:看|一下|一眼|下)(?!着办)|核对|检查|评估|复核|审阅)|(?:我|我只是|我只|这回我只|这次只|先)\s*(?:让|请)(?:你|另一个会话)(?:只|先)?(?:看(?:看|一下|一眼|下)|核对|检查|评估|复核)|(?:请|帮我|麻烦|你)(?:你|来|先){0,2}(?:看|独立验收|验收)(?:看|一下|一遍)?|帮我看看|(?:把|将).{1,26}给我看(?:一下|一眼|看))|(?:^(?:请|麻烦|你能(?:不能)?|能不能|可不可以|先|帮我|你|你先|你去|给我|换个会话|让另一个会话){1,5}[\s，,]*(?:[给帮]我)?(?:看(?:看|一下|一眼|完再说|下)(?!着办)|核对|检查|评估|看看|做个独审|按原样复核|只读|说说|分析|复盘|验收(?:一下|一遍|看看))|^(?:只(?:是)?|光|先|就)(?:看|查|读|评|汇总|复核)|^(?:我想|我让|我要)(?:请)?你(?:先|帮我)?(?:看看|核对|评估|检查|说说|分析))/u
const leadTake = /^(?:(?:好|对|行|可以|成|嗯|这个|这样|那就|那|后面|接下来|现在|这次|本轮|这活|这件事|这事|这个事|这个工作|这项工作|这块|这部分|这个项目|请|麻烦|交给你了|就按咱们说的|就按我们说的|按咱们刚才说的|就按(?:我们)?刚才(?:商量|确认|定|聊|说)的|按(?:照)?之前(?:定|说)的)[\s，,:：]*)*/u
const directTake = /^(?:(?:你|由你|让你|请你|交由你|都交给你)(?:自己|来|全面|直接|亲自|先|现在|全权|就|负责|帮我|可以|可直接){0,5}(?:接着(?:(?:往下|继续)?做|处理|推进|负责|改|干|跟进|来)|接过(?:来|去|手|这个)|接手|继续(?:做|处理|推进|改|干|跟进|负责|完成|接手|来)|负责(?:到底|完成|这件事|这事|交付|收尾|后续|推进|接下来的事)?(?!看|查|检查|核对|评估|旁观|试用|审阅)|统筹(?:后续|推进)?|接管|做(?:完|到底|下去|到交付)|(?:做好|把.{1,36}做(?:完|下去|好)))|交给你(?:来(?:接手|继续做|完成|做完)|做完|负责(?:后续|到底))?|(?:接着|继续)(?:做|处理|推进|负责|改|干|跟进|完成|交付)(?!的|有用吗)|做吧|继续吧|开始吧|你来做(?:完|下去|到底)?)(?:$|[^\p{Script=Latin}])/u
// Spoken follow-through often has no formal verb such as “接手”. Keep
// completion, comparison and quoted descriptions out of this narrow path.
const conversationalTake = /^(?:(?:我(?:现在|就|还是|正式)?把(?:这件事|这事|这项工作|这个活儿?|后续|接下来的事|这个项目|它)(?:都|就|全权|直接)?交给你(?:来)?(?:做|办|弄|负责|处理)?(?:了)?)|(?:(?:你|由你)(?:就|先|直接|自己|来|帮我|给我|这边|现在|负责){0,4}(?:(?:接着|继续|接下去|往下)(?:往下)?(?:弄|做|干|办|跟进|处理|推进|跟|改)(?:这个|这项工作|这件事|下去|完|好)?|弄(?:完|好|下去)?|接下(?:去|来)|跟到底|继续)))(?:吧|啊|呀|哈|哦|啦|了|就行|就好|好了|可以了){0,3}$/u
const takeNegation = /(?:(?:不用|无需|别|不要|先不|暂不|暂时不|不必|不让|没让|没说|没有让|并非|不是|非要|为什么|想不想|考虑)(?:你|他|现在|再|继续|接着|让你|接手|负责|交给|工作|推进|干活|做)|(?:(?:这(?:件事|项工作|块)|这个项目))?我(?:还是)?自己(?:来|做|负责|接手)$|我(?:不会|没|没有)(?:要求你|让你|说让你))/u
const revokeHandover = /(?:^(?:(?:这件事|这个工作|这个项目)?你)?(?:现在|暂时|先)?(?:不用|不必|不要|别|不)(?:再)?(?:接手|接着[做弄]|继续[做弄]|往下[做弄]|负责|处理|参(?:加|与)|做(?:了)?$)|^(?:我(?:并)?没(?:有)?(?:让|要求)|我不是让)(?:你|这个会话)(?:再|继续)?(?:接手|接着做|负责|继续做)|^(?:(?:这(?:件事|项工作|块)|这个项目))?我(?:还是)?自己(?:来|做|负责|接手)$)/u
const revokeEarlier = /^(?:(?:诶|哎|唉|等等|哎呀|算了|不对|不行|不是|先等等)[，,:：\s]*|(?:刚才|刚刚|前面|上一句|上一条|我前面|我说过|之前).{0,14}(?:撤回|作废|取消|不算|不作数|说错了|说反了)|(?:收回|撤回|取消)(?:我)?(?:刚才|刚刚|前面|上面))(?=[\s\S]*$)/u
const standaloneRevoke = /^(?:(?:刚才|刚刚|前面|上一句)(?:这句|那句|说的|这话|的话)?(?:撤回|作废|不算)|不|不对|错了|说错了|我说错了|口误|上一句作废|刚才的不算|那句不算|我收回刚才的话|刚才那个不对|不是|等等|等一下|等下|算了)$/u
const scopeReturn = /^(?:那(?:就|他|她|我们|你)|所以|然后|结果|这么着|那样|这会儿|只要|就会|就可以)/u
const reference = /(?:这(?:个|种|项|部分|版|件事)|那(?:个|种|项|部分|版|件事)|刚才|刚刚|咱们说的|上(?:次|一版|一条|一个)|前面|原来|旧方案|既定|同上|照旧|原样|其它|其他|别的|剩下|就这样|就这么)/u
const internalNegation = /(?:不要定|没(?:有)?定|不一定|没(?:有)?说|不等于|不能算|不代表|并不是|不是要|不是(?:我)?(?:说|定|让)|我不会|不(?:要|想|必|能|该|会|会再|用)让)/u
const modificationVerb = /(?:改(?:为|成|到|用|回|掉|动|长|短|大|小|亮|暗|早|晚|紧|松|宽|窄|快|慢)|更改|修改|换成|换掉|调(?:为|成|到|整)|切换|设为|设成|定为|定成|删掉|重做)/u
const disallowsChange = /^(?:(?:这次|这条|这件事|现阶段|这轮|目前|现在|先|还|暂时|暂且|我|我们|你|你们|千万|一定|最好|请|我希望|我要求|我们希望|原则上|还是|这次先|也|确实|实际上|其实|肯定|仍然|就是|并|更)[\s，,]*){0,6}(?:请勿|勿|别(?:再|去|给我)?|不(?:要|应|该|准|许|能|可以|建议|用|需要|想|打算|接受|认可|同意|乐意|赞成)|不(?:太|大|是很)(?:同意|赞成)|不得|无需|无须|没(?:有)?必要|拒绝|反对)(?!忘|只|必然|代表)/u
const negationWithTwoReadings = /^(?:(?:我|我们|这次|其实|其实我|也|并|当然|也许|不一定|未必|说不上|不是说)[\s，,]*){0,6}(?:并非|不是|不能|不见得|不一定|未必|也不算|很难说|说不上|没(?:有)?|谈不上|并没(?:有)?|也不|不)(?:明确|很|太|真|完全|是|能|会|一定|真的|说|算|代表|希望|就是|也|再|想|不是真|就不)?(?:反对|拒绝|不同意|不赞成|不同意|不(?:敢|用|想|能|意味着|改|换|要|必|许|该|可以|需要|认可|接受|把|将|让|接手|做)|别)(?=\p{L}|[:：\s]|$)/u
const unnamedNegativeLead = /^(?:(?:我(?:们)?(?:并|也|还是|其实)?)?(?:不认同|不同意|不赞成|不接受|反对|不行|不采用|拒绝)$|(?:请|现在|这次)?(?:别|不要|不能|不许|请勿)(?:把|将)[^。]{1,32}$)/u
const sendsElsewhere = /^(?:(?:我|我(?:想|要|希望|考虑)|你|你(?:来|去)|我们|改让|现在|这次|本轮|接下来|还是|就|交由|给|这事|这个事情|先)[\s，,]*){0,6}(?:让|叫|请|交给|交由|换(?:个|成)?|由)?(?:另(?:外)?(?:一|个|一个|一位|一些)?(?:个|位)?(?:会话|模型|代理|助手|工位|同事|人)|(?:其他|其它|别的)(?:会话|模型|代理|助手|工位|同事|人)|别人|换个会话|下一(?:个|位|名)(?:会话|模型|代理|助手|工位|同事|人)|那(?:个|位)(?:会话|模型|代理|助手|工位|同事|人))[^。！？!?]{0,18}(?:接手|接着(?:做|处理|负责)|负责到底|来负责|接下去做|承担后续|继续(?:做|处理|负责)|交付|接管)/u
const limitsToReview = /^(?:(?:我|你|我只想让你|这次|本轮|这回|先)(?:就|先)?(?:只|只需|只要|只是|仅)|只|仅)(?:先|要你|让你|负责)?(?:看(?:看|下|一眼|完|一下)?|评阅|审阅|复核|质检|验收|测试|查阅|做(?:一下|一遍)?(?:独审|评测))/u
const scopedReviewTask = /^(?:你|请你|由你|麻烦你|帮我)(?:来|先|只|继续|接着|负责){0,6}(?:做(?:一下|一遍)?|跑一遍|跑)?(?:这个|这(?:个|项)|那(?:个|项))?[^。！？!?]{0,25}(?:测试|验收|复核|评阅|审阅|独立试用|只读检查)(?:一下|下|一遍|看看|就好|即可|就行|吧|了|啊)?$/u
const replacesReview = /^(?:我改主意(?:了)?|我重新决定|现在正式决定|现在我明确让你|这件事我正式交给你|这整个(?:项目|工作)交给你|这(?:个|件|项)?(?:活|件?事|工作|项目)你负责到底|(?:这次|现在|这回)你(?:来)?接手整个)/u
const sendsHere = /^(?:(?:但是|但|现在|其实|正式|最后|我决定|我想改|我改主意|我还是|这次|这回|这件事|这个事情|就|先|请|麻烦)[\s，,:：]*){0,6}(?:交给你|由你|你|我让你|我交给你)/u

const preferences = /(?:^(?:以后|今后|平常|平时|一贯|从今天起|从现在起|以后默认|日常|通常|每次)(?:我|我们|你|其实|最好|优先|一般|能)?(?:只|都|先|尽量|默认|希望|不|直接|就|请|能|用|保留|叫|称呼|保持|让我|别|按|要|说|喜欢)|(?:以后|今后|从今往后).{0,10}(?:叫我|称呼我)|(?:称呼|叫)我.{1,22}(?:就好|就行)|^以后默认(?:使用|用|开|可以))/u
const keep = /(?:照旧|保持(?:原|不改|不变|现在)|(?:原版|原有|之前|旧的|现在|当前).{0,10}(?:留着|保留)|原样(?:留下|保留)?|(?:先)?保留(?:老|旧|当前|原)(?:版|方案|模式|样式)|别(?:换|动|改|删|移)|不用(?:再|去)?(?:换|动|改|删|移动)|不(?:要|需要)(?:改|换|动|删|移)|不(?:动|换|改|删|移|调整)|(?:保留|留着|留住)(?:之前|原来|现有|当前|现行|原有|原来的|现状|原本|这一|原先))/u
const hold = /(?:^(?:.{1,14})?(?:还是|先|暂时|暂且)(?:先)?(?:别|不用|不要|不)(?:定|启动|开工|做|发布|上线|联系)|^(?:先|暂时|本轮|现在|暂且|这次|暂且先)(?:别|不|不必|不用)(?:做|着急做|启动|开工|决定|定|发布|上线|联系|开|改方向|考虑|处理)|(?:等|到).{1,32}(?:再)(?:决定|做|发|定|开工|调整)|先放着|(?:先|暂时|暂且)(?:搁|放一放|暂停|缓一缓|搁置|等一下)|^(?:这次|本轮|现在)?(?:不用|先别)做|先(?:看|读|了解)(?:一下)?$)/u
const rejection = /(?:明确否决|正式否决|^(?:我|我明确|这次|现在|最终|决定|正式)?(?:驳回|否决|撤回|不再采用|拒绝采用|取消|放弃|去掉|删掉|淘汰|退掉)(?=[\p{L}\p{N}“"《])|(?:不(?:用|采纳|采用|考虑)|放弃|否掉|删掉|驳回)(?:这(?:个|套|项|版)?|那(?:个|套|项|版)?|旧(?:的)?|原(?:来的)?|先前(?:的)?|上次(?:的)?|刚才(?:的)?)(?:方案|提案|提议|看法|版本|做法|东西|页面|说法|设计|[A-Z]\b)|(?:这|那)(?:个|版|件|项|套).{0,16}(?:明确不要了|就不做了|拒绝|否决|不做了|取消|驳回|不采用|不要了|直接撤回)|^不用.{1,25}了$|(?:方案|提案|选项|原版).{0,20}不通过(?:了|吧)?$|明确.{0,10}(?:不采纳|不采用))/iu
const change = /(?:改(?:为|成|到|用|回)(?!什么|怎么|哪个|哪种|哪天|何时|多少|谁|咋|是否)|(?:把|将).{1,36}(?:改掉|换掉|(?<!转|变|兑|互|交|更|替|重)换成|挪到|移到|改回|向后推|向前挪|恢复到)|(?:切换|切|挪|移|推迟|提前|(?<!转|变|兑|互|交|更|替|重)换|调|调整)(?:回|到|成|为|至|去)(?!什么|怎么|哪个|哪种|哪天|何时|多少|谁|咋)|(?:就|只|请|你|这次|还是|这回)(?:换成|改用|修改|改)(?!天|一改|动大|名字是不|的吗|一下想法)|不(?:再)?用.{1,36}(?:换|改|就)(?:用|为|成|按)|^换(?:一个|个|套|位|种)(?!会话看看)|(?:就|确认|确定)(?:换|改|延后|提前)|(?:只|仅)(?:是|有)?改(?:了|动)?[\p{L}\p{N}]{2,26}$|(?:按钮|标题|颜色|配色|边框|字体|字号|地图).{0,4}改(?=蓝|红|绿|粉|灰|黑|白|深|浅))/u
const requestedAction = /^(?:(?:请|麻烦|拜托|现在|接下来|然后|这次|这回|本轮|现在就|就|给我|帮我|先|你来|你去|你先|你|你得|你需要|你应该|你可以|我希望你|我想请你|我想让你|我需要你|现在你|按)(?:[\s，,:：]*)?){1,6}(?:看|审|查|核|复|从|对|开|做|找|整理|验证|实测|测|跑|写|发|问|确认|装|打开|运行|处理|修|比较|考虑|确定|给|继续|接|先|规划|用|分析|试|负责|发挥|回|听|体会|看一下|作|交付|清|写|加|降|改|收|查|留|创建|新建|带|保留|删除|移动|解释|评估|判断|实现|替|选|把|将|不要|别|思考|来(?:验收|检查|核对|看看))/u
const choice = /(?:正式(?:定|决定|通过|采用|确定)|(?:已经|就这么|现在|最终|一致|我)(?:明确)?(?:定了|决定(?:用|要|按|让|先|把|采用)|拍板|确认(?:选|用|要|采用|按|把)|确定(?:选|用|要|采用|按|把))|(?:确认|确定)(?:使用|采用|做成|发布|方案|上线|是|要)|(?:还是|就|先|明确)(?:照|按|采用|定为|确定使用|用|选)(?:第|原|旧|现|这个|那个|这套|那版|[A-Z]\b|.{1,38}(?:版|方案|说的|定的))|(?:我(?:正式)?同意.{0,8}(?:采用|按|上线|发布)|就这么定|就按(?:这个|那个|这版|那版|之前|咱们|我们|刚说|刚才)(?:的|做|来|走|继续做)?|^(?:按|照)(?:现在|原|旧|第|之前|这个|那个|这版|那版|[A-Z]\b).{1,30}(?:做|用|处理|执行|启动|成为|走|来)$)|(?:时间|名称|标题|名字|上线|交付|布局|配色|颜色|版式|方法).{0,8}(?:就定|定为了|定成|就采用)|^(?:通过|批准|允许)(?:这(?:一)?(?:个|版|项|套)|采用|上线|发布)|(?:这版|这套|这(?:项|个)方案)(?:正式)?通过(?:了)?$)/iu
const approval = /^(?:这(?:个|版|套|项|件事)?(?:就|直接)?|我们?(?:就|确认|明确)?|正式)?(?:定了|做吧|接着做|继续做|干吧|通过了|就这样做)(?:啊|吧|了|哈)?$/u
const interest = /挺(?:好|不错|行|喜欢|顺眼)|蛮(?:好|不错|行|喜欢)|(?:还|很|也|挺|比较|有点)(?:可以|不错|好看|满意|喜欢|认可|感兴趣)|(?:我|我们)(?:就)?(?:很|蛮|真的|挺|比较)?(?:喜欢|欣赏|倾向|更想|支持)|^(?:我觉得|感觉|我看|其实|也许|或许)(?:还)?(?:很|蛮|挺)?(?:行|好|不错)|值得(?:试|考虑|肯定)|^可以考虑|^(?:可以|行啊|还行|OK|行吧|好啊|好吧)$/iu
const goal = /(?:^(?:我们的|我的|我这次的|这次的|这件事的|真正的|最终的)?(?:目标|目的|打算|期望|最终希望|希望|我希望|我想要|我主要想|我需要|我平常需要|我想(?:让|有|做成|保证))|(?:最后|最终|主要|整体)(?:想|要|得|需要)(?:做到|实现|确保)|(?:只|主要|最终)(?:要|希望|是|想)(?:实现|保证|解决|能让)|^(?:需求是|希望的是|核心是))/u
const formalKinds = new Set(['decision', 'change', 'reject', 'keep', 'hold', 'correction', 'preference'])
const backtrackKinds = new Set(['decision', 'change', 'correction', 'reject', 'hold', 'keep', 'goal', 'request', 'interest', 'context', 'preference'])
const assentQuestion = /^(?:(?:你觉得)?(?:可以吗|行吗|可不可以|行不行|好吗|你觉得怎样|你觉得怎么样|你说呢|你看行不行|你看可以吗|还是(?:要|选|用|做|换)?[^。！!?？]{1,25}[？?]))$/u
const namedKeep = /(?:^.{2,24}?(?:先|就|都|必须|继续|务必)?(?:保留|照旧|留着|都不变)$|(?:照|用|保持|还是|保留)(?:原来的|原先的|老的|旧的|之前的|当前的|原定的|上次的|原有的)(?:方案|设计|版式|版本|做法|样子)?$)/u
const settledChoice = /(?:就|正式|最后|明确|已经|我们)定(?:成|为|在)[\p{L}\p{N}#].{0,90}/u
const reportedApproval = /(?:我|我们)(?:已经|只|单独|也|挺|还是)?认可[\p{L}\p{N}]{1,30}/u
const pendingVerification = /(?:验收|验证|测试|试用|检查|复核|审核)(?:结果)?(?:还|尚|仍然|当前|目前)?(?:没(?:有)?过|未通过|没(?:有)?通过|还未|未完成|没完成|待验|还未完成|未开始|没结论|无结论)(?:[了啊吗呢呀哈]?)$/u
const withoutObject = /^(?:还|依然|继续|就|仍然|还是)(?:(?:按|照|用)(?:照)?)?(?:(?:上次|之前|原来|刚才|前面)(?:那(?:个|件|项|条)?|的){0,2}|这个|那个|原来的)(?:来|做|走|处理|继续)?$/u
const timedPush = /(?:每(?:周|天|日|隔|月|年|隔天)|(?:每天|每周|周一到周五|准时)|定时|工作日|到了.{1,18}就).{0,30}(?:推送|通知|提醒|唤醒|发送|发给我|报给我)/u
const noInterruption = /(?:先|暂时|平时|就)?(?:别|不要|不用|无需|不必)(?:主动|再|还)?(?:提醒|通知|推送|唤醒|打扰)(?:我|用户|聊天|会话)?/u
const reviewOnly = /^(?:(?:我|这次|这轮|先)?(?:只要|只想让|只需|只请|只是让)(?:你|另一个会话)(?:先|单独)?(?:看看|看一下|看一眼|核对|验证|检查|评估|复核|审阅))(?!.{0,40}(?:就|才|便|后))/u
const namingTypesOfSpeech = /^(?:(?:包括|包含|区分|分清|判断|辨别|说明|弄明白|记录下|以及|比如)?(?:哪些|哪个|哪种|什么才)(?:是|属于|算|表明|代表|确定|被|还|可以)|(?:怎么|如何)(?:区分|辨别|判断|识别)(?:哪些|哪个|讨论|举例|例子|想法))/u
const describingAction = /^(?:你|它|对方|程序|模型|会话|前端|软件|系统)(?:后面|前面|后来|刚刚|刚才|之前|以前|当时|已经|一直|曾经).{0,26}(?:做了|改了|改成了|展示了|提到了|打开了|显示了|放进了|写了|给我(?:看|展现)了)|^你(?:就|只|全)(?:把)?什么.{0,20}(?:给我|展示给我|给我看)(?:了|过)(?:呀|啊)?$/u
const conversationalQuestion = /^(?:怎么|怎样|如何|为什么|为啥|哪些|哪个|什么)(?:做|才|区分|理解|划分|分类|识别|接|算|用|办|验证|查|测试|判断)|^(?:这|那|现(?:在|有))?.{0,26}(?:哪些|哪个|谁|如何|怎么)(?:内容|用途|情况|条件|作用|方式|验证|实现|接手|展示|决定|回复|给谁|选择)$/u
const noClaimKinds = new Set(['example', 'question', 'uncertain', 'context'])
const requestedKinds = new Set([...formalKinds, ...noClaimKinds, 'interest', 'goal', 'request'])

function core(text) {
  return text.trim().replace(trailing, '').replace(fillers, '').trim()
}

function addSpan(spans, input, rawStart, rawEnd, flags) {
  while (rawStart < rawEnd && /\s/u.test(input[rawStart])) rawStart++
  while (rawEnd > rawStart && /\s/u.test(input[rawEnd - 1])) rawEnd--
  if (rawEnd > rawStart && /[\p{L}\p{N}]/u.test(input.slice(rawStart, rawEnd))) {
    spans.push({ start: rawStart, end: rawEnd, text: input.slice(rawStart, rawEnd), ...flags })
  }
}

function clauseSpans(input) {
  const spans = []
  const stack = []
  let start = 0
  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    if (stack.length && char === stack.at(-1)) {
      stack.pop()
      continue
    }
    if (closing.has(char)) {
      stack.push(closing.get(char))
      if (stack.length >= 48) break
      continue
    }
    if (!stack.length && punctuation.test(char)) {
      if ((char === ',' || char === '，') && /\d/u.test(input[index - 1] ?? '') && /\d/u.test(input[index + 1] ?? '')) continue
      let end = index + 1
      while (end < input.length && punctuation.test(input[end])) end++
      addSpan(spans, input, start, end, { sentenceEnd: /[。！？!?\n\r；;]/u.test(input.slice(index, end)) })
      index = end - 1
      start = end
    }
  }
  // Open quotes make the remaining text unusable as direct evidence. Keep its
  // location so the model can recognize a possibly incomplete dictation.
  addSpan(spans, input, start, input.length, { sentenceEnd: true, incomplete: !!stack.length })
  return spans.reduce((result, span) => {
    const before = result.at(-1)
    if (before && !before.sentenceEnd && !before.incomplete && !span.incomplete &&
        (explicitCorrection.test(core(before.text)) && /^不是(?:\s|[\p{L}\p{N}])/u.test(core(span.text)) ||
         /^不是[\p{L}\p{N}]/u.test(core(before.text)) && /^(?:而是|是说|应该是)(?=\S)/u.test(core(span.text)))) {
      before.end = span.end
      before.text = input.slice(before.start, span.end)
      before.sentenceEnd = span.sentenceEnd
    } else result.push(span)
    return result
  }, [])
}

function isScopedIntroduction(text) {
  const surface = core(text).replace(/^[其情]实|^[就这那]样|^好[了吧]?|^那|^嗯|^我想说/u, '')
  return conditional.test(surface) || quotedSpeech.test(surface) || illustration.test(surface)
}

function divideUnpunctuated(input, clause) {
  const spans = []
  if (clause.incomplete) return [clause]
  const visible = clause.text
  const cuts = [...visible.matchAll(inlineBoundary)].map(match => match.index)
  if (!cuts.length) return [clause]
  const quoted = openGroupPositions(visible, cuts)
  let offset = 0
  for (const cut of cuts) {
    if (cut <= offset + 1) continue
    const tail = visible.slice(cut)
    const preceding = visible.slice(offset, cut)
    // Never cut inside someone's quoted words, or turn a conditional result
    // into an order without a clear signal that direct speech has resumed.
    if (quoted.has(cut)) continue
    const completedAside = closesExample(core(preceding)) && illustration.test(core(preceding))
    if (!completedAside && isScopedIntroduction(preceding) &&
        !certainReturn.test(core(tail).replace(/^(?:不过|但是|但)/u, ''))) continue
    // "颜色我挺喜欢" is one statement. An explicit retrospective aside
    // can end when the speaker switches directly to first-person feedback.
    if (tail.match(startsEvaluation)?.index === 0 && !completedAside) continue
    // A second mention of the target only starts a clause if a previous
    // action is already visible. This keeps "我说标题改成……" together.
    const reopensWithTopic = tail.match(topicName)?.index === 0
    const sentenceOpen = /[对把给将想为与和]$/u.test(preceding.trim())
    if (reopensWithTopic && (sentenceOpen || !hasStatement(preceding))) continue
    addSpan(spans, input, clause.start + offset, clause.start + cut, { sentenceEnd: false })
    offset = cut
  }
  addSpan(spans, input, clause.start + offset, clause.end, { sentenceEnd: clause.sentenceEnd })
  return spans
}

function hasStatement(text) {
  return [choice, change, keep, rejection, explicitCorrection, interest, goal, innerAlternatives]
    .some(pattern => pattern.test(text))
}

function openGroupPositions(text, cuts) {
  const open = new Set()
  const stack = []
  let before = 0
  for (const cut of cuts) {
    for (; before < cut; before++) {
      const char = text[before]
      if (stack.length && char === stack.at(-1)) stack.pop()
      else if (closing.has(char)) stack.push(closing.get(char))
    }
    if (stack.length) open.add(cut)
  }
  return open
}

function decisionSurface(text) {
  return core(text).replace(/^(?:(?:不过|但是|但|而且|另外|同时|还有|其实|所以|然后|接下来|另外还有|第一|第二)[，,:：\s]*)+/u, '')
}

// A named item ("我刚才说的那份周报") can introduce a fresh instruction.
// It does not quote the rest of the sentence; keep reported commands separate.
const namedReminder = /^(?:我|我们)?(?:刚才|上次|前面|先前|之前)(?:说|提到|提过|说过|聊)的(?:这|那)(?:一)?(?:款|套|个|篇|件|份|项|张|本|次|封|批)(?!.*(?:让|说|命令|接手|负责|例子|比方|示范|样本|指令|原话|那句话|[“"「『])).{1,26}$/u
const retractAside = /(?:我|那个|这句话|上面那句|后面这个|刚才这句|前面那句)?(?:就|也|不过|只是|只|就是|仅仅是)?(?:随口(?:一说|说说|说的|提一嘴)|开(?:个)?玩笑|打个比方而已|举例而已|说着玩)(?:而已|的|啦|呀|啊|罢了|哈)?$/u
// Strip filler only inside an addressed imperative, never inside the
// preserved quote or a document name. Asking about wording is not an order.
const aboutWording=/(?:接(?:着|手)|继续|负责|交给你|交由你|接管|接过来).{0,15}(?:是什么意思|啥意思|什么含义|怎么理解|什么意思|指的是什么|是指什么|你怎么理解|这句话|叫做什么|这几个字|算不算|到底是个什么|怎么说才对|是怎么回事|是个例子|是个比方|是不是|要不要|意味着什么)/u
function roleOf(text) {
  if(aboutWording.test(text))return ''
  text=text.replace(/^(?:哦+|哎+|诶+|嗯+|呃+)[\s，,]*/u,'')
    .replace(/^(这件事|这事|这事情|这个事|这个事情|这个工作|这个项目|这个活儿?|这块|这部分|这个|这回|那就|接下来|后面|那件事|那事)(?:啊|呀|呢|吧|哈|嘛|哦|呃|嗯|哎|诶|\s){1,6}(?=你|就由你|由你|交给你|请你|麻烦你)/u,'')
  const describesDelegate = /(?:接着[做弄]|继续[做弄]|接手|负责|交给你)(?:的(?!确实|的确)|以后|之后|的话|意味着|这(?:句|几个字|个说法|类情况)|(?:就|还是)?算了)|^(?:我|我们)(?:只|只是)(?:提到|举例|讨论过)/u
  if (takeNegation.test(text) || internalNegation.test(text) || describesDelegate.test(text)) return ''
  if (/^(?:我|我们)(?:就|只)?(?:只是|就|只)?想(?:请|让)你(?:只|先|帮我)?(?:看看|看一下|评评|检查|瞅|审阅)/u.test(text))return 'review'
  if (isReview(text)||/^(?:你|请你|麻烦你)(?:帮我|给我|只|先|就){0,3}(?:瞅瞅|瞧瞧|瞅一眼|瞧一眼|过目|过一眼|看一看)/u.test(text)) return 'review'
  if (speechQuestion.test(text)) return ''
  let remainder = text.replace(/^(?:这(?:个)?(?:件|项)?(?:事情|事儿)|这回)[\s，,:：]*/u, '').replace(leadTake, '')
    .replace(/^(你|由你|请你|麻烦你)(?:啊|呀|呢|哈|嘛|哦|呃|嗯|\s){1,6}(?=就|现在|接|继续|来|把|负责|往下|直接)/u,'$1')
  if (!remainder && /^(?:交给你了|这事交给你了)$/u.test(text)) remainder = '交给你'
  // "让你继续" inside "我如果让你继续" was handled before role resolution.
  // Do not treat a general description of what a conversation *could* do as
  // a handover.
  if (/^(?:(?:我(?:就|现在|想|希望|是要|要)?|这回我|这事我)(?:要|想|希望|请|是要|现在)?(?:让|请)(?:你))/u.test(remainder)) {
    remainder = remainder.replace(/^(?:我.{0,12}|这(?:事|回)我.{0,12})(?:让|请)(?=你)/u, '')
  }
  if (/^(?:你|由你)(?:先|现在|以后|继续|负责|接着){0,3}(?:复核|评阅|审阅|看看|查看|检查|验收|评估|审稿|旁观)/u.test(remainder))return 'review'
  if (directTake.test(remainder) || conversationalTake.test(remainder)) return 'take'
  return ''
}

function isReview(text) {
  return reviewOnly.test(text) || limitsToReview.test(text) || scopedReviewTask.test(text) || readOnlyReview.test(text) ||
    /^(?:你|你只|你这边|你先|你来|你可以)(?:(?:先|只|负责)?看完(?:就行|即可|就好|就够了)|只?看(?:看)?就行|只读就行)/u.test(text) ||
    /^(?:你|请你|由你|麻烦你)(?:来|先|负责|再){0,3}(?:把.{1,28}|(?:给|帮)我)?(?:看看|看一下|查一下|核对|复核|只读|检查|评估|验证|审阅)/u.test(text)
}

function classify(unit, inherited) {
  const text = decisionSurface(unit.text)
  const cautions = []
  if (unit.incomplete) return { kind: 'uncertain', cautions: ['incomplete_quotation'] }
  if (!text) return { kind: 'context', cautions }
  const asr = asrUncertain.test(text)
  const asks = aboutWording.test(text) || speechQuestion.test(unit.text) || conversationalQuestion.test(text) || namingTypesOfSpeech.test(text)
  const questionAboutExamples = /^(?:(?:你|我|我们|它|这个|那个|这个东西|你这个|你到底|想问下)(?:究竟|到底|前面|之前|曾经|那|能|要|有)?(?:怎么|如何|要不要|能不能|是不是)|(?:怎么|怎样|如何|为什么|为啥|哪些|哪个|什么)(?:做|才|区分|理解|划分|分类|识别|接|算))/u
  if (!inherited && namedReminder.test(text)) return {kind:'context',cautions}
  if (!inherited && /^(?:刚才|前面|上一句|刚刚)我说的是[^，,。:：“”"]{1,26}[，,]不是[^，,。:：“”"]{1,26}$/u.test(text)&&!asks)
    return {kind:'correction',cautions,needsContext:true}
  if (retractAside.test(text))return {kind:'example',cautions:['illustration']}
  if (!inherited && namingTypesOfSpeech.test(text)) return { kind: 'question', cautions }
  if (!inherited && describingAction.test(text)) return { kind: 'context', cautions }
  if (inherited === 'example' || inherited === 'exampleBody' || announcesExample.test(text) || exampleLabel.test(text) ||
      wrapsUpExample.test(text) || (illustration.test(text) && !questionAboutExamples.test(text))) {
    return { kind: 'example', cautions: ['illustration'] }
  }

  if (inherited === 'quotation' || quotedSpeech.test(text) ||
      /^(?:[“"「『][\s\S]+[”"」』]$|转述|我复述|我引用|我只是复述)/u.test(text)) {
    return { kind: 'context', cautions: ['reported_speech'] }
  }
  if (inherited === 'condition' || (conditional.test(text) && !reviewOnly.test(text))) {
    if (asks) return { kind: 'question', cautions: ['conditional'] }
    return { kind: 'uncertain', cautions: ['conditional'] }
  }
  if (asr) {
    // A declared correction can be applied only when the corrected wording is
    // actually supplied. "识别错了" alone is just a caution.
    if (explicitCorrection.test(text) && !asks && !innerAlternatives.test(text)) {
      return { kind: 'correction', cautions, needsContext: true }
    }
    return { kind: 'uncertain', cautions: ['possible_asr_error'] }
  }
  if (innerAlternatives.test(text) || unresolvedChoice.test(text)) return { kind: 'uncertain', cautions: ['not_settled'] }
  if (withoutObject.test(text)) return { kind: 'uncertain', cautions: ['missing_object'], needsContext: true }
  if (pendingVerification.test(text)) return { kind: 'uncertain', cautions: ['verification_pending'] }
  if (illustrativePostscript.test(text)) return { kind: 'example', cautions: ['illustration'] }
  if (/^(?:玩笑|开个玩笑|我开玩笑|开玩笑说|随口举|就是个玩笑)/u.test(text)) return { kind: 'example', cautions: ['illustration'] }

  const action = roleOf(text)
  if (asks) {
    if (action === 'review' && !/^(?:我(?:没|不)明白|为什么|为啥|你为什么|你打算|怎么会|你已经)/u.test(text)) {
      return { kind: 'request', action, cautions }
    }
    return { kind: 'question', cautions }
  }
  if (/(?:改|换|调|定|删|接手)/u.test(text) && negationWithTwoReadings.test(text)) {
    return { kind: 'uncertain', cautions: ['double_negation'] }
  }
  if (modificationVerb.test(text) && disallowsChange.test(text)) {
    return { kind: 'keep', cautions: ['declines_change'], needsContext: true }
  }
  if (inherited === 'negativeLead' && modificationVerb.test(text)) {
    return { kind: 'uncertain', cautions: ['negated_wording'], needsContext: true }
  }
  if (sendsElsewhere.test(text)) return { kind: 'request', cautions: ['delegate_elsewhere'] }
  if (explicitCorrection.test(text)) return { kind: 'correction', cautions, needsContext: true }
  if (standaloneRevoke.test(text) || /^(?:不是要|我(?:不是|不会)让|我没说|我没有说|我没让|我没有让)/u.test(text)) {
    return { kind: 'uncertain', cautions: ['corrects_prior_wording'] }
  }
  if (internalNegation.test(text) && !hold.test(text) && !rejection.test(text) && !keep.test(text)) {
    return { kind: 'uncertain', cautions: ['negated_wording'] }
  }
  if (action === 'review') return { kind: 'request', action, cautions }
  if (resumedSubject(unit.text))return {kind:'request',cautions}
  if (spokenPause(unit.text))return {kind:'hold',cautions}
  if (preferences.test(text)) return { kind: 'preference', cautions }
  if (hold.test(text)) return { kind: 'hold', cautions }
  if (keep.test(text) || namedKeep.test(text) || /都不变(?:了)?$/u.test(text)) return { kind: 'keep', cautions }
  if (rejection.test(text)) return { kind: 'reject', cautions }

  // "我希望调整", "我觉得也可以换" and similar forms describe a direction,
  // not evidence that the user already chose it.
  const tentative = /^(?:我(?:也|其实|本来|目前|还是)?(?:在想|想(?:了想|以后|试试|考虑|先看|着|要|让)?|觉得|倾向|上次觉得|可能|个人|建议|希望)|也可以|我看可以|要不|我看|也许|要不要|可能(?:可以|要|就|会)|(?:理论上|暂时看来|看上去)可以)/u.test(text)
  if (tentative && !action) {
    if (goal.test(text) || requestedAction.test(text)) return { kind: 'goal', cautions }
    return { kind: 'interest', cautions: ['proposed'] }
  }
  if (change.test(text)) return { kind: 'change', cautions }
  if (choice.test(text) || settledChoice.test(text) || approval.test(text)) {
    return { kind: 'decision', ...(action && { action }), cautions }
  }
  if (action) return { kind: 'request', action, cautions }
  if (requestedAction.test(text)) return { kind: 'request', cautions }
  if (goal.test(text)) return { kind: 'goal', cautions }
  if (interest.test(text) || reportedApproval.test(text)) return { kind: 'interest', cautions }
  if (timedPush.test(text) || noInterruption.test(text)) return { kind: 'request', cautions }
  return { kind: 'context', cautions }
}

function closesExample(surface) {
  return retrospectiveExample.test(surface) ||
    (/^(?:这|那|刚才|上面)/u.test(surface) && illustrativePostscript.test(surface))
}

function scopeFrom(surface, unit) {
  if (unit.kind === 'example' && (illustration.test(surface) || exampleLabel.test(surface)) &&
      !closesExample(surface)) return 'example'
  if (unit.cautions.includes('reported_speech') && quotedSpeech.test(surface) &&
      !/^(?:[“"「『].*[”"」』]|我复述|我引用)/u.test(surface)) return 'quotation'
  if (unit.cautions.includes('conditional') && !unit.sentenceEnd) return 'condition'
  if (unit.action === 'review' && /^只要你/u.test(surface) && !unit.sentenceEnd) return 'condition'
  if (!unit.sentenceEnd && unnamedNegativeLead.test(surface)) return 'negativeLead'
  return ''
}

function returnToDirectSpeech(text, scope) {
  if (!scope) return false
  const surface = core(text)
  if (scope === 'exampleBody') return false
  if (scope === 'negativeLead') return /^(?:但是|不过|但|而是|现在明确|正式决定)/u.test(surface)
  if (/^(?:回到正题|说回正题|言归正传|回来说|正式决定)/u.test(surface)) return true
  const pivot = surface.replace(/^(?:但是|不过|然而|但)[，,:：\s]*/u, '')
  if (scope === 'condition') {
    return /^(?:但|不过|然而)/u.test(surface) && certainReturn.test(pivot) && !conditional.test(pivot)
  }
  // Quoted statements may include "这次就做" and "我决定" verbatim. For a
  // report, require a pivot or an explicit first-person contrast.
  if (scope === 'quotation') {
    return /^(?:但|不过|然而|而我|我(?:自己|本次|这次)(?:是|只|还|没|不|的意思|已经))/u.test(surface) &&
      !conditional.test(pivot) && !quotedSpeech.test(pivot)
  }
  return certainReturn.test(pivot) && !scopeReturn.test(pivot) && !conditional.test(pivot)
}

function downgrade(unit, reason, kind = 'uncertain') {
  unit.kind = kind
  unit.cautions = [...new Set([...unit.cautions, reason])]
  delete unit.action
}

function turnBack(units, index) {
  const unit = units[index]
  const text = decisionSurface(unit.text)
  if (unit.cautions.includes('reported_speech') || unit.cautions.includes('conditional')) return
  const prior = units[index - 1]
  if (!prior) return
  const isExamplePostscript = /^(?:刚才|上面|之前|那|这)(?:个|句|段|个说法|句话)?(?:只是|就是|仅仅是|是)?我(?:随口|随便)?(?:打(?:了)?个比方|举(?:了)?个例子|随口一说)(?:而已|罢了|啊)?$/u.test(text) || retractAside.test(text) || wrapsUpExample.test(text) || (illustrativePostscript.test(text) &&
    (!/[。！？!?；;\r\n]\s*$/u.test(prior.text) || /^(?:这|那|刚才|上面)/u.test(text)))
  const askingForAssent = unit.kind === 'question' && assentQuestion.test(text)
  const ownsCorrection = unit.kind === 'correction' || unit.kind === 'uncertain' ||
    unit.kind === 'reject' || unit.cautions.includes('possible_asr_error')
  const negatesDelegation = prior.action === 'take' && revokeHandover.test(text)
  if (!(isExamplePostscript || askingForAssent || negatesDelegation ||
      (ownsCorrection && (revokeEarlier.test(text) || standaloneRevoke.test(text))))) return
  if (!backtrackKinds.has(prior.kind)) return
  // Mark the immediately preceding clause. Broader historical targets are
  // chosen against the work ledger, not inferred from this turn.
  if (prior.cautions.includes('reported_speech') || prior.cautions.includes('conditional')) return
  if (isExamplePostscript) downgrade(prior, 'illustration', 'example')
  else downgrade(prior, askingForAssent ? 'pending_assent' : 'retracted_in_turn')
}

function decideIntent(units) {
  let take
  let review
  let question
  let redirected = false
  let readingOnly = false
  let explicitReversal = false
  for (const unit of units) {
    const surface = decisionSurface(unit.text)
    if (retractAside.test(surface) && take && /^(?:刚才|前面|上面|这句|那句|我刚才)/u.test(surface)) {
      downgrade(take,'retracted_in_turn')
      take=undefined
    }
    if (unit.cautions.includes('delegate_elsewhere')) {
      if (take) downgrade(take, 'retracted_in_turn')
      take = undefined
      redirected = true
    }
    if (unit.action === 'take' && redirected) {
      if (sendsHere.test(surface)) redirected = false
      else downgrade(unit, 'delegate_elsewhere')
    }
    if (unit.action === 'take' && readingOnly) {
      if (replacesReview.test(surface) || (explicitReversal && sendsHere.test(surface))) readingOnly = false
      else downgrade(unit, 'review_scope')
    }
    if (unit.action === 'take') take = unit
    if (unit.action === 'review') {
      review = unit
      if (limitsToReview.test(surface) ||
          /^(?:只(?:是|要|用)?|先(?:只|不要)|我(?:只|只是)|这次只|这轮只)/u.test(surface)) {
        readingOnly = true
        if (take) downgrade(take, 'retracted_in_turn')
        take = undefined
      }
    }
    if (unit.kind === 'question') question = unit
    if (unit.kind !== 'example' && !unit.cautions.includes('conditional') && !unit.cautions.includes('reported_speech') &&
        revokeHandover.test(decisionSurface(unit.text))) {
      if (take) downgrade(take, 'retracted_in_turn')
      take = undefined
    }
    explicitReversal = unit.kind === 'context' && /^(?:我改主意了?|我改变主意了?|我重新决定了?|我改一下交代)$/u.test(surface)
  }
  if (take) return { intent: 'take', intentUnit: take.id }
  if (review) return { intent: 'review', intentUnit: review.id }
  if (question) return { intent: 'discuss', intentUnit: question.id }
  return { intent: 'none' }
}

function flagNotificationConflict(units) {
  const timing = units.filter(unit => unit.kind === 'request' || formalKinds.has(unit.kind))
    .filter(unit => timedPush.test(decisionSurface(unit.text)))
  if (!timing.length) return
  const quiet = units.filter(unit => unit.kind === 'request' || formalKinds.has(unit.kind))
    .filter(unit => noInterruption.test(decisionSurface(unit.text)))
  if (!quiet.length) return
  for (const unit of new Set([...timing, ...quiet])) downgrade(unit, 'notification_scope_conflict')
}

// Names often lead a spoken instruction without punctuation. Accept such
// a subject only against the actual work the caller has just located.
const shortenedWorkName=s=>s.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'')
export function workReferences(title){
  const name=shortenedWorkName((title||'').replace(/[-_ ]?20\d{6}$/u,''))
  const keys=new Set([name])
  // Keep only title delimiters supplied in the real catalogue. A fragment
  // from the middle of an unmarked name is never enough to choose a job.
  const cited=title?.match(/^\s*[《「『]([^《》「」『』]{2,64})[》」』]/u)
  if(cited)keys.add(shortenedWorkName(cited[1]))
  const prefix=name.replace(/(?:项目小样|设计稿|小样|样稿|项目|工作|任务|原稿|试作|样书|编辑|排版|设计|方案)$/u,'')
  if(prefix.length>=3)keys.add(prefix)
  return [...keys].filter(key=>key.length>=2)
}
function roleForWork(text,title){
  if(!title||!text||text.length>180)return ''
  const named=decisionSurface(text).match(/^(?:(?:我这边|咱们|我们|咱|那个|这个|那份|这份|这本|那本|之前那个|刚才那个|关于|说回|对了|就|现在)[\s,，]*){0,4}(.{2,65}?)(?:的事(?:情|儿)?|这件事|这个项目|这事|这边|这块|这个事|那件事|后面的事|啥的|啊|呢|呀|就){0,3}((?:你|由你|交给你).{0,64})$/u)
  if(!named)return ''
  const label=shortenedWorkName(named[1])
  if(!workReferences(title).includes(label))return ''
  const action=roleOf(named[2])
  return action?{action,label}:null
}

export function analyzeSpeech(text,options={}) {
  if (typeof text !== 'string' || text.length > 20000) throw Error('请输入最多 20,000 字的口语原话')
  const clauses = clauseSpans(text).flatMap(clause => divideUnpunctuated(text, clause))
  let inherited = ''
  const units = clauses.map((span, index) => {
    const { sentenceEnd, incomplete, ...coordinates } = span
    if (returnToDirectSpeech(span.text, inherited)) inherited = ''
    const analysis = classify(span, inherited)
    const unit = { id: 'u' + (index + 1), ...coordinates, ...analysis }
    if(!inherited&&!unit.action&&!unit.cautions.length&&['context','request'].includes(unit.kind)){
      const named=roleForWork(span.text,options.workTitle)
      if(named){unit.kind='request';unit.action=named.action;unit.namedWork=named.label}
    }
    if ((formalKinds.has(unit.kind) || unit.action === 'take') &&
        (reference.test(core(unit.text)) || /第[一二三四五六七八九十\d]{1,5}版|用原来的|和上次一样/u.test(core(unit.text)))) unit.needsContext = true
    const surface = decisionSurface(span.text)
    const closedExample = unit.kind === 'example' && closesExample(surface)
    if (unit.kind === 'example' && (announcesExample.test(surface) ||
        (exampleLabel.test(surface) && exampleLabel.exec(surface)?.[0].length === surface.length))) inherited = 'exampleBody'
    else if (sentenceEnd) inherited = ''
    else if (inherited !== 'exampleBody') inherited = closedExample ? '' : scopeFrom(surface, { ...unit, sentenceEnd }) || inherited
    return unit
  })
  for (let index = 1; index < units.length; index++) turnBack(units, index)
  flagNotificationConflict(units)
  return { units, ...decideIntent(units) }
}

function evidenceError(reason, kind = 'uncertain', unit) {
  return { allowed: false, kind, reason, ...(unit && { unit: unit.id, start: unit.start, end: unit.end }) }
}

/**
 * Only an exact substring of this turn can support a proposed point. The
 * category is a ceiling on what the program can justify from these words.
 * The caller still checks summary fidelity, attribution and the work entry
 * a pronoun or correction refers to.
 */
export function guardPoint(analysis, point) {
  const quote = typeof point?.quote === 'string' ? point.quote.trim() : ''
  if (!requestedKinds.has(point?.kind)) return evidenceError('unknown_kind')
  if (!quote || quote.length > 180 || !/[\p{L}\p{N}]/u.test(quote)) return evidenceError('missing_quote')
  if (!Array.isArray(analysis?.units)) return evidenceError('missing_analysis')

  const matches = []
  for (const unit of analysis.units) {
    const at = unit.text.indexOf(quote)
    if (at === -1) continue
    if (unit.text.indexOf(quote, at + 1) !== -1) return evidenceError('ambiguous_quote')
    matches.push({ unit, at })
  }
  if (matches.length !== 1) return evidenceError(matches.length ? 'ambiguous_quote' : 'quote_not_in_single_clause')

  const { unit, at } = matches[0]
  const evidence = { unit: unit.id, start: unit.start + at, end: unit.start + at + quote.length,
    ...(unit.needsContext && { needsContext: true }), ...(unit.action && { action: unit.action }) }
  if (unit.kind !== point.kind) {
    if (unit.kind === 'decision' && !unit.cautions.length && !unit.action) {
      const text = decisionSurface(quote)
      const safer =
        (point.kind === 'goal' && goal.test(text)) ||
        (point.kind === 'keep' && (keep.test(text) || namedKeep.test(text)))
      if (safer && !speechQuestion.test(quote) && !conditional.test(text) && !internalNegation.test(text)) {
        return { allowed: true, kind: point.kind, ...evidence }
      }
    }
    let observed = unit.kind
    // A nearby valid decision does not validate a different proposed claim.
    // Never upgrade a mismatch to another strong category automatically.
    if (formalKinds.has(observed) || observed === 'request' || observed === 'goal') observed = 'uncertain'
    return { allowed: false, kind: observed, reason: unit.cautions[0] ?? 'category_mismatch', ...evidence }
  }
  if (formalKinds.has(point.kind) || point.kind === 'request' || point.kind === 'goal') {
    const isWholeSurface = core(quote) === core(unit.text)
    if (!isWholeSurface) {
      const nested = classify({ text: quote }, '')
      if (nested.kind !== point.kind || (unit.action && nested.action !== unit.action)) {
        return { allowed: false, kind: 'uncertain', reason: 'insufficient_quote', ...evidence }
      }
    }
  }
  return { allowed: true, kind: unit.kind, ...evidence }
}
